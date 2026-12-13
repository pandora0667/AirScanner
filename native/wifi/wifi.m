// AirScanner's Wi-Fi access inside the app's own process: CoreWLAN and Location Services.
//
// macOS gives network names (SSID) and BSSIDs only to a program with Location Services
// access, and that access belongs to an app bundle. The packaged app loads this module,
// so the permission is AirScanner's own and no second program has to be started. (A
// development run still uses the helper app in native/helper, because the Electron it
// runs in has no usage description to ask for the permission with.)
//
// It speaks the helper's messages, one JSON text each, so the main process treats the
// two alike (src/main/helper.ts):
//
//   open(listener)   start; listener(text) is called with every response and event
//   write(text)      a request, {"id":1,"cmd":"scan"}; answered through the listener
//   close()          stop
//
//   responses  {"id":1,"ok":true,"data":{...}}  or  {"id":1,"ok":false,"error":{...}}
//   events     {"event":"ready",...}, {"event":"authorization","status":"..."},
//              {"event":"wifi","type":"power|ssid|bssid|link|country"}
//
// Scans take seconds, so nothing here runs on the thread that calls write(), which in
// the app is the main thread: requests are answered from queues of their own and reach
// JavaScript through a thread-safe function. Only what Location Services requires of the
// main thread is done there.
//
// Node-API is a stable C ABI, so the few declarations used are written out here rather
// than taken from Node's headers, which are not always installed.

#import <CoreLocation/CoreLocation.h>
#import <CoreWLAN/CoreWLAN.h>
#import <Foundation/Foundation.h>
#include <os/lock.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// MARK: Node-API (js_native_api.h, node_api.h)

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_threadsafe_function__ *napi_threadsafe_function;
typedef int napi_status; // an enum in the headers; napi_ok is 0
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_finalize)(napi_env env, void *data, void *hint);
typedef void (*napi_threadsafe_function_call_js)(napi_env env, napi_value callback, void *context, void *data);
typedef enum { napi_tsfn_release, napi_tsfn_abort } napi_threadsafe_function_release_mode;
typedef enum { napi_tsfn_nonblocking, napi_tsfn_blocking } napi_threadsafe_function_call_mode;

extern napi_status napi_get_cb_info(napi_env env, napi_callback_info info, size_t *argc, napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char *buffer, size_t size, size_t *length);
extern napi_status napi_create_string_utf8(napi_env env, const char *text, size_t length, napi_value *result);
extern napi_status napi_get_undefined(napi_env env, napi_value *result);
extern napi_status napi_call_function(napi_env env, napi_value receiver, napi_value function, size_t argc, const napi_value *argv, napi_value *result);
extern napi_status napi_create_function(napi_env env, const char *name, size_t length, napi_callback callback, void *data, napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *name, napi_value value);
extern napi_status napi_throw_error(napi_env env, const char *code, const char *message);
extern napi_status napi_create_threadsafe_function(
    napi_env env, napi_value function, napi_value resource, napi_value resource_name, size_t max_queue_size, size_t initial_thread_count, void *finalize_data,
    napi_finalize finalize, void *context, napi_threadsafe_function_call_js call_js, napi_threadsafe_function *result);
extern napi_status napi_call_threadsafe_function(napi_threadsafe_function function, void *data, napi_threadsafe_function_call_mode mode);
extern napi_status napi_release_threadsafe_function(napi_threadsafe_function function, napi_threadsafe_function_release_mode mode);
extern napi_status napi_unref_threadsafe_function(napi_env env, napi_threadsafe_function function);

static const int MODULE_VERSION = 2; // the helper app is version 1

// MARK: Output

/// Guards `listener` and `authorization`, which the queues read and the main thread sets.
static os_unfair_lock stateLock = OS_UNFAIR_LOCK_INIT;
/// Where messages go. NULL while closed; anything sent then is dropped.
static napi_threadsafe_function listener;

static void send(NSDictionary *message) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:message options:0 error:NULL];
    if (data == nil) return;
    char *text = malloc(data.length + 1);
    if (text == NULL) return;
    memcpy(text, data.bytes, data.length);
    text[data.length] = '\0';
    os_unfair_lock_lock(&stateLock);
    // Handed over while locked, so that close() cannot release the function in between.
    napi_status status = listener != NULL ? napi_call_threadsafe_function(listener, text, napi_tsfn_nonblocking) : 1;
    os_unfair_lock_unlock(&stateLock);
    if (status != 0) free(text);
}

static void reply(id identifier, NSDictionary *data) {
    send(@{@"id": identifier ?: NSNull.null, @"ok": @YES, @"data": data});
}

static void fail(id identifier, NSString *code, NSString *message) {
    send(@{@"id": identifier ?: NSNull.null, @"ok": @NO, @"error": @{@"code": code, @"message": message}});
}

/// Runs on the JavaScript thread: passes one message to the listener.
static void deliver(napi_env env, napi_value callback, void *context, void *data) {
    (void)context;
    char *text = data;
    // Both are NULL when the environment is shutting down; the message is only freed.
    if (env != NULL && callback != NULL) {
        napi_value argument, receiver, result;
        if (napi_create_string_utf8(env, text, SIZE_MAX, &argument) == 0 && napi_get_undefined(env, &receiver) == 0) {
            napi_call_function(env, receiver, callback, 1, &argument, &result);
        }
    }
    free(text);
}

/// The environment is gone, with or without close(): nothing may be sent any more.
static void listenerFinalized(napi_env env, void *data, void *hint) {
    (void)env, (void)data, (void)hint;
    os_unfair_lock_lock(&stateLock);
    listener = NULL;
    os_unfair_lock_unlock(&stateLock);
}

// MARK: CoreWLAN to JSON

static id orNull(id value) {
    return value ?: NSNull.null;
}

static id bandName(CWChannelBand band) {
    switch (band) {
    case kCWChannelBand2GHz: return @"2.4";
    case kCWChannelBand5GHz: return @"5";
    case kCWChannelBand6GHz: return @"6";
    default: return NSNull.null;
    }
}

static id widthMHz(CWChannelWidth width) {
    switch (width) {
    case kCWChannelWidth20MHz: return @20;
    case kCWChannelWidth40MHz: return @40;
    case kCWChannelWidth80MHz: return @80;
    case kCWChannelWidth160MHz: return @160;
    default: return NSNull.null;
    }
}

static id channelJSON(CWChannel *channel) {
    if (channel == nil) return NSNull.null;
    return @{@"number": @(channel.channelNumber), @"band": bandName(channel.channelBand), @"width": widthMHz(channel.channelWidth)};
}

static const struct { CWSecurity security; const char *name; } SECURITY_NAMES[] = {
    {kCWSecurityNone, "none"},
    {kCWSecurityWEP, "wep"},
    {kCWSecurityDynamicWEP, "dynamic-wep"},
    {kCWSecurityWPAPersonal, "wpa-personal"},
    {kCWSecurityWPAPersonalMixed, "wpa-personal-mixed"},
    {kCWSecurityWPA2Personal, "wpa2-personal"},
    {kCWSecurityPersonal, "personal"},
    {kCWSecurityWPAEnterprise, "wpa-enterprise"},
    {kCWSecurityWPAEnterpriseMixed, "wpa-enterprise-mixed"},
    {kCWSecurityWPA2Enterprise, "wpa2-enterprise"},
    {kCWSecurityEnterprise, "enterprise"},
    {kCWSecurityWPA3Personal, "wpa3-personal"},
    {kCWSecurityWPA3Enterprise, "wpa3-enterprise"},
    {kCWSecurityWPA3Transition, "wpa3-transition"},
    {kCWSecurityOWE, "owe"},
    {kCWSecurityOWETransition, "owe-transition"},
};

static const struct { CWPHYMode mode; const char *name; } PHY_NAMES[] = {
    {kCWPHYMode11a, "11a"}, {kCWPHYMode11b, "11b"}, {kCWPHYMode11g, "11g"}, {kCWPHYMode11n, "11n"}, {kCWPHYMode11ac, "11ac"}, {kCWPHYMode11ax, "11ax"}, {kCWPHYMode11be, "11be"},
};

#define COUNT(array) (sizeof(array) / sizeof((array)[0]))

static NSString *securityName(CWSecurity security) {
    for (size_t index = 0; index < COUNT(SECURITY_NAMES); index++) {
        if (SECURITY_NAMES[index].security == security) return @(SECURITY_NAMES[index].name);
    }
    return @"unknown";
}

static id phyName(CWPHYMode mode) {
    for (size_t index = 0; index < COUNT(PHY_NAMES); index++) {
        if (PHY_NAMES[index].mode == mode) return @(PHY_NAMES[index].name);
    }
    return NSNull.null;
}

static NSDictionary *networkJSON(CWNetwork *network) {
    NSMutableArray *security = [NSMutableArray array];
    for (size_t index = 0; index < COUNT(SECURITY_NAMES); index++) {
        if ([network supportsSecurity:SECURITY_NAMES[index].security]) [security addObject:@(SECURITY_NAMES[index].name)];
    }
    NSMutableArray *phy = [NSMutableArray array];
    for (size_t index = 0; index < COUNT(PHY_NAMES); index++) {
        if ([network supportsPHYMode:PHY_NAMES[index].mode]) [phy addObject:@(PHY_NAMES[index].name)];
    }
    return @{
        @"ssid": orNull(network.ssid),
        @"bssid": orNull(network.bssid),
        @"rssi": @(network.rssiValue),
        @"noise": @(network.noiseMeasurement),
        @"channel": channelJSON(network.wlanChannel),
        @"security": security,
        @"phy": phy,
        @"beaconInterval": @(network.beaconInterval),
        @"countryCode": orNull(network.countryCode),
        @"ibss": network.ibss ? @YES : @NO,
        @"ie": orNull([network.informationElementData base64EncodedStringWithOptions:0]),
    };
}

static NSDictionary *interfaceJSON(CWInterface *interface) {
    CWChannel *channel = interface.wlanChannel;
    NSInteger rssi = interface.rssiValue;
    return @{
        @"name": orNull(interface.interfaceName),
        @"power": interface.powerOn ? @YES : @NO,
        @"ssid": orNull(interface.ssid),
        @"bssid": orNull(interface.bssid),
        @"rssi": @(rssi),
        @"noise": @(interface.noiseMeasurement),
        @"txRate": @(interface.transmitRate),
        @"txPower": @(interface.transmitPower),
        @"channel": channelJSON(channel),
        @"phy": phyName(interface.activePHYMode),
        @"security": securityName(interface.security),
        @"countryCode": orNull(interface.countryCode),
        @"hardwareAddress": orNull(interface.hardwareAddress),
        @"connected": channel != nil && rssi != 0 ? @YES : @NO,
    };
}

// MARK: Location authorization

/// Location Services status as the app's messages name it. Read by the queues, so it is
/// kept here rather than asked of the location manager, which belongs to the main thread.
static NSString *authorization = @"unknown";

static NSString *currentAuthorization(void) {
    os_unfair_lock_lock(&stateLock);
    NSString *status = authorization;
    os_unfair_lock_unlock(&stateLock);
    return status;
}

static NSString *authorizationName(CLAuthorizationStatus status) {
    switch (status) {
    case kCLAuthorizationStatusNotDetermined: return @"not-determined";
    case kCLAuthorizationStatusRestricted: return @"restricted";
    case kCLAuthorizationStatusDenied: return @"denied";
    case kCLAuthorizationStatusAuthorizedAlways: return @"authorized";
    // "When in use" (4): what requestWhenInUseAuthorization grants, though the macOS
    // headers do not name it.
    default: return (int)status == 4 ? @"authorized" : @"unknown";
    }
}

@interface AirScannerAuthorizer : NSObject <CLLocationManagerDelegate>
@property(nonatomic, strong) CLLocationManager *manager;
@end

@implementation AirScannerAuthorizer

- (instancetype)init {
    self = [super init];
    if (self != nil) {
        _manager = [CLLocationManager new];
        _manager.delegate = self;
    }
    return self;
}

/// Works out the status and passes it to `then` on a queue. Whether Location Services
/// is switched on at all is a question that may block, so it is not asked on this thread.
- (void)refreshThen:(void (^)(NSString *status))then {
    CLAuthorizationStatus status = self.manager.authorizationStatus;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        NSString *name = [CLLocationManager locationServicesEnabled] ? authorizationName(status) : @"services-disabled";
        os_unfair_lock_lock(&stateLock);
        authorization = name;
        os_unfair_lock_unlock(&stateLock);
        if (then != nil) then(name);
    });
}

- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    (void)manager;
    [self refreshThen:^(NSString *status) {
        send(@{@"event": @"authorization", @"status": status});
    }];
}

- (void)locationManager:(CLLocationManager *)manager didFailWithError:(NSError *)error {
    (void)manager, (void)error;
}

@end

// MARK: Wi-Fi events

@interface AirScannerMonitor : NSObject <CWEventDelegate>
@end

@implementation AirScannerMonitor

- (void)powerStateDidChangeForWiFiInterfaceWithName:(NSString *)interfaceName {
    (void)interfaceName;
    send(@{@"event": @"wifi", @"type": @"power"});
}

- (void)ssidDidChangeForWiFiInterfaceWithName:(NSString *)interfaceName {
    (void)interfaceName;
    send(@{@"event": @"wifi", @"type": @"ssid"});
}

- (void)bssidDidChangeForWiFiInterfaceWithName:(NSString *)interfaceName {
    (void)interfaceName;
    send(@{@"event": @"wifi", @"type": @"bssid"});
}

- (void)linkDidChangeForWiFiInterfaceWithName:(NSString *)interfaceName {
    (void)interfaceName;
    send(@{@"event": @"wifi", @"type": @"link"});
}

- (void)countryCodeDidChangeForWiFiInterfaceWithName:(NSString *)interfaceName {
    (void)interfaceName;
    send(@{@"event": @"wifi", @"type": @"country"});
}

@end

// MARK: Requests

static CWWiFiClient *client;
/// Link readings use a second client and queue so that they keep flowing during a scan.
static CWWiFiClient *linkClient;
/// Scans block for seconds and must not overlap, so they get a serial queue of their own.
static dispatch_queue_t wifiQueue;
static dispatch_queue_t linkQueue;
static AirScannerMonitor *monitor;
static AirScannerAuthorizer *authorizer;

static NSDictionary *statusJSON(void) {
    CWInterface *interface = linkClient.interface;
    return @{@"version": @(MODULE_VERSION), @"authorization": currentAuthorization(), @"interface": orNull(interface.interfaceName), @"power": interface != nil && interface.powerOn ? @YES : @NO};
}

static void scan(id identifier, BOOL cachedOnly) {
    CWInterface *interface = client.interface;
    if (interface == nil) {
        fail(identifier, @"no-interface", @"No Wi-Fi interface found");
        return;
    }
    if (!interface.powerOn) {
        fail(identifier, @"power-off", @"Wi-Fi is turned off");
        return;
    }
    NSSet<CWNetwork *> *networks = nil;
    BOOL cached = cachedOnly;
    if (cachedOnly) {
        networks = interface.cachedScanResults ?: [NSSet set];
    } else {
        NSError *error = nil;
        networks = [interface scanForNetworksWithName:nil includeHidden:YES error:&error];
        if (networks == nil) {
            // The radio is often busy (another scan in flight); the cache is still useful.
            NSSet<CWNetwork *> *fallback = interface.cachedScanResults;
            if (fallback.count > 0) {
                networks = fallback;
                cached = YES;
            } else {
                fail(identifier, @"scan-failed", [NSString stringWithFormat:@"%@ (%ld)", error.localizedDescription ?: @"The scan failed", (long)error.code]);
                return;
            }
        }
    }
    NSMutableArray *list = [NSMutableArray arrayWithCapacity:networks.count];
    for (CWNetwork *network in networks) [list addObject:networkJSON(network)];
    reply(identifier, @{
        @"timestamp": @((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
        @"cached": cached ? @YES : @NO,
        @"authorization": currentAuthorization(),
        @"interface": interfaceJSON(interface),
        @"networks": list,
    });
}

/// Runs `work` on `queue`. Whatever goes wrong inside is answered, never thrown into the app.
static void answer(dispatch_queue_t queue, id identifier, void (^work)(void)) {
    dispatch_async(queue, ^{
        @autoreleasepool {
            @try {
                work();
            } @catch (NSException *exception) {
                fail(identifier, @"exception", exception.reason ?: exception.name);
            }
        }
    });
}

static void handle(NSString *text) {
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    id parsed = data != nil ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
    NSDictionary *request = [parsed isKindOfClass:NSDictionary.class] ? parsed : nil;
    NSString *command = [request[@"cmd"] isKindOfClass:NSString.class] ? request[@"cmd"] : nil;
    if (command == nil) {
        fail(nil, @"bad-request", @"Malformed request");
        return;
    }
    id identifier = request[@"id"];

    if ([command isEqualToString:@"status"]) {
        [authorizer refreshThen:^(NSString *status) {
            (void)status;
            answer(linkQueue, identifier, ^{ reply(identifier, statusJSON()); });
        }];
    } else if ([command isEqualToString:@"authorize"]) {
        // On this thread, the main one in the app: the system's prompt is asked for here.
        [authorizer.manager requestWhenInUseAuthorization];
        [authorizer refreshThen:^(NSString *status) {
            (void)status;
            answer(linkQueue, identifier, ^{ reply(identifier, statusJSON()); });
        }];
    } else if ([command isEqualToString:@"interface"]) {
        answer(linkQueue, identifier, ^{
            CWInterface *interface = linkClient.interface;
            if (interface == nil) {
                fail(identifier, @"no-interface", @"No Wi-Fi interface found");
                return;
            }
            reply(identifier, interfaceJSON(interface));
        });
    } else if ([command isEqualToString:@"channels"]) {
        answer(wifiQueue, identifier, ^{
            CWInterface *interface = client.interface;
            if (interface == nil) {
                fail(identifier, @"no-interface", @"No Wi-Fi interface found");
                return;
            }
            NSMutableArray *channels = [NSMutableArray array];
            for (CWChannel *channel in interface.supportedWLANChannels) [channels addObject:channelJSON(channel)];
            reply(identifier, @{@"channels": channels});
        });
    } else if ([command isEqualToString:@"scan"]) {
        BOOL cachedOnly = [request[@"cached"] isKindOfClass:NSNumber.class] && [request[@"cached"] boolValue];
        answer(wifiQueue, identifier, ^{ scan(identifier, cachedOnly); });
    } else {
        fail(identifier, @"unknown-command", [@"Unknown command: " stringByAppendingString:command]);
    }
}

// MARK: Module

static void stop(void) {
    os_unfair_lock_lock(&stateLock);
    napi_threadsafe_function open = listener;
    listener = NULL;
    os_unfair_lock_unlock(&stateLock);
    if (open == NULL) return;
    [client stopMonitoringAllEventsAndReturnError:NULL];
    client.delegate = nil;
    authorizer.manager.delegate = nil;
    monitor = nil;
    authorizer = nil;
    napi_release_threadsafe_function(open, napi_tsfn_release);
}

/// open(listener): starts watching Wi-Fi and Location Services.
static napi_value moduleOpen(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arguments[1], name;
    if (napi_get_cb_info(env, info, &count, arguments, NULL, NULL) != 0 || count < 1) {
        napi_throw_error(env, NULL, "open(listener) needs a function");
        return NULL;
    }
    stop();
    napi_threadsafe_function created = NULL;
    if (napi_create_string_utf8(env, "airscanner-wifi", SIZE_MAX, &name) != 0 ||
        napi_create_threadsafe_function(env, arguments[0], NULL, name, 0, 1, NULL, listenerFinalized, NULL, deliver, &created) != 0) {
        napi_throw_error(env, NULL, "open(listener) needs a function");
        return NULL;
    }
    // Waiting for Wi-Fi events must not by itself keep a program from ending.
    napi_unref_threadsafe_function(env, created);

    @autoreleasepool {
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            wifiQueue = dispatch_queue_create("airscanner.wifi", DISPATCH_QUEUE_SERIAL);
            linkQueue = dispatch_queue_create("airscanner.link", DISPATCH_QUEUE_SERIAL);
            client = [CWWiFiClient sharedWiFiClient];
            linkClient = [CWWiFiClient new];
        });
        os_unfair_lock_lock(&stateLock);
        listener = created;
        os_unfair_lock_unlock(&stateLock);

        authorizer = [AirScannerAuthorizer new];
        monitor = [AirScannerMonitor new];
        client.delegate = monitor;
        static const CWEventType EVENTS[] = {CWEventTypePowerDidChange, CWEventTypeSSIDDidChange, CWEventTypeBSSIDDidChange, CWEventTypeLinkDidChange, CWEventTypeCountryCodeDidChange};
        for (size_t index = 0; index < COUNT(EVENTS); index++) [client startMonitoringEventWithType:EVENTS[index] error:NULL];

        [authorizer refreshThen:^(NSString *status) {
            send(@{@"event": @"ready", @"version": @(MODULE_VERSION), @"authorization": status});
        }];
    }
    return NULL;
}

/// write(text): one request.
static napi_value moduleWrite(napi_env env, napi_callback_info info) {
    size_t count = 1, length = 0;
    napi_value arguments[1];
    if (napi_get_cb_info(env, info, &count, arguments, NULL, NULL) != 0 || count < 1 || napi_get_value_string_utf8(env, arguments[0], NULL, 0, &length) != 0) {
        napi_throw_error(env, NULL, "write(text) needs a string");
        return NULL;
    }
    char *buffer = malloc(length + 1);
    if (buffer == NULL) return NULL;
    @autoreleasepool {
        if (napi_get_value_string_utf8(env, arguments[0], buffer, length + 1, &length) == 0) {
            NSString *text = [[NSString alloc] initWithBytes:buffer length:length encoding:NSUTF8StringEncoding];
            @try {
                if (text != nil && authorizer != nil) handle(text);
            } @catch (NSException *exception) {
                fail(nil, @"exception", exception.reason ?: exception.name);
            }
        }
    }
    free(buffer);
    return NULL;
}

/// close(): stops. Requests still under way are not answered.
static napi_value moduleClose(napi_env env, napi_callback_info info) {
    (void)env, (void)info;
    @autoreleasepool {
        stop();
    }
    return NULL;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    static const struct { const char *name; napi_callback callback; } FUNCTIONS[] = {{"open", moduleOpen}, {"write", moduleWrite}, {"close", moduleClose}};
    for (size_t index = 0; index < COUNT(FUNCTIONS); index++) {
        napi_value function;
        if (napi_create_function(env, FUNCTIONS[index].name, strlen(FUNCTIONS[index].name), FUNCTIONS[index].callback, NULL, &function) == 0) {
            napi_set_named_property(env, exports, FUNCTIONS[index].name, function);
        }
    }
    return exports;
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) {
    return 8;
}
