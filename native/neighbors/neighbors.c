// Reads the IPv4 neighbour (ARP) table inside the process that loads this module.
//
// macOS shows the hardware addresses of other devices to an app's own process, but not
// to the tools that app starts: `arp -an` run by AirScanner comes back empty and
// `ifconfig` reports 02:00:00:00:00:00, even with Local Network access granted. So the
// device list cannot be built from `arp`. This module asks the kernel directly, from
// inside the app, the same way `arp` does (the routing sysctl), and hands the entries
// to JavaScript. It is a Node-API addon, loaded by src/main/neighbors.ts.
//
// Node-API is a stable C ABI, so the few declarations used are written out here rather
// than taken from Node's headers, which are not always installed.

#include <arpa/inet.h>
#include <errno.h>
#include <net/if.h>
#include <net/if_dl.h>
#include <net/route.h>
#include <netinet/if_ether.h>
#include <netinet/in.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/sysctl.h>

// MARK: Node-API (js_native_api.h, node_api.h)

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status; // an enum in the headers; napi_ok is 0
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

extern napi_status napi_create_array(napi_env env, napi_value *result);
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_create_string_utf8(napi_env env, const char *str, size_t length, napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *utf8name, napi_value value);
extern napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value);
extern napi_status napi_create_function(
    napi_env env, const char *utf8name, size_t length, napi_callback cb, void *data, napi_value *result);

// MARK: The table

// More than any subnet this app scans (a /22 has 1022 hosts).
#define MAX_ENTRIES 4096

// Socket addresses in a routing message are padded to four bytes, as in Apple's arp.c.
#define ROUNDUP(length) ((length) > 0 ? (1 + (((length) - 1) | (sizeof(uint32_t) - 1))) : sizeof(uint32_t))

/// The kernel's dump of routes that carry link-layer information. The caller frees it.
static char *read_table(size_t *length) {
    int mib[6] = {CTL_NET, PF_ROUTE, 0, AF_INET, NET_RT_FLAGS, RTF_LLINFO};
    for (int attempt = 0; attempt < 4; attempt++) {
        size_t needed = 0;
        if (sysctl(mib, 6, NULL, &needed, NULL, 0) != 0) return NULL;
        // The table can grow between asking for its size and reading it.
        needed += needed / 8 + 1024;
        char *buffer = malloc(needed);
        if (buffer == NULL) return NULL;
        if (sysctl(mib, 6, buffer, &needed, NULL, 0) == 0) {
            *length = needed;
            return buffer;
        }
        free(buffer);
        if (errno != ENOMEM) return NULL;
    }
    return NULL;
}

static int set_string(napi_env env, napi_value object, const char *name, const char *text) {
    napi_value value;
    return napi_create_string_utf8(env, text, strlen(text), &value) == 0 && napi_set_named_property(env, object, name, value) == 0;
}

/// neighbors(): [{ ip, mac, interface }] for every IPv4 neighbour with an Ethernet address.
static napi_value neighbors(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value list;
    if (napi_create_array(env, &list) != 0) return NULL;

    size_t length = 0;
    char *table = read_table(&length);
    if (table == NULL) return list;

    uint32_t count = 0;
    size_t offset = 0;
    while (count < MAX_ENTRIES && offset + sizeof(struct rt_msghdr) <= length) {
        // Copied out, so nothing depends on how the kernel aligned the message.
        struct rt_msghdr header;
        memcpy(&header, table + offset, sizeof header);
        if (header.rtm_msglen < sizeof header || header.rtm_msglen > length - offset) break;
        const char *address = table + offset + sizeof header;
        const char *end = table + offset + header.rtm_msglen;
        offset += header.rtm_msglen;

        // Destination (the neighbour's IP address) followed by gateway (its link-layer address).
        if ((header.rtm_addrs & (RTA_DST | RTA_GATEWAY)) != (RTA_DST | RTA_GATEWAY)) continue;
        if ((size_t)(end - address) < sizeof(struct sockaddr_in)) continue;
        struct sockaddr_in destination;
        memcpy(&destination, address, sizeof destination);
        if (destination.sin_family != AF_INET) continue;

        size_t step = ROUNDUP(destination.sin_len);
        if (step > (size_t)(end - address)) continue;
        const char *link = address + step;
        if ((size_t)(end - link) < offsetof(struct sockaddr_dl, sdl_data)) continue;
        struct sockaddr_dl fixed;
        memcpy(&fixed, link, offsetof(struct sockaddr_dl, sdl_data));
        if (fixed.sdl_family != AF_LINK || fixed.sdl_alen != ETHER_ADDR_LEN) continue;
        size_t used = offsetof(struct sockaddr_dl, sdl_data) + (size_t)fixed.sdl_nlen + ETHER_ADDR_LEN;
        if (used > (size_t)(end - link)) continue;
        const unsigned char *hardware = (const unsigned char *)link + offsetof(struct sockaddr_dl, sdl_data) + fixed.sdl_nlen;

        char ip[INET_ADDRSTRLEN];
        if (inet_ntop(AF_INET, &destination.sin_addr, ip, sizeof ip) == NULL) continue;
        char mac[3 * ETHER_ADDR_LEN];
        snprintf(mac, sizeof mac, "%02x:%02x:%02x:%02x:%02x:%02x", hardware[0], hardware[1], hardware[2], hardware[3], hardware[4], hardware[5]);
        char name[IF_NAMESIZE] = "";
        if (if_indextoname(fixed.sdl_index != 0 ? fixed.sdl_index : header.rtm_index, name) == NULL) name[0] = '\0';

        napi_value entry;
        if (napi_create_object(env, &entry) != 0) break;
        if (!set_string(env, entry, "ip", ip) || !set_string(env, entry, "mac", mac) || !set_string(env, entry, "interface", name)) break;
        if (napi_set_element(env, list, count, entry) != 0) break;
        count++;
    }
    free(table);
    return list;
}

// MARK: Module

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    napi_value function;
    if (napi_create_function(env, "neighbors", strlen("neighbors"), neighbors, NULL, &function) == 0) {
        napi_set_named_property(env, exports, "neighbors", function);
    }
    return exports;
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) {
    return 8;
}
