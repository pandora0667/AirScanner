// Self-test of neighbors.c.
//
// The module runs inside the app's main process, where a wrong read takes the whole app
// down, and its parser cannot be tried from a terminal: there the kernel hands a tool an
// empty table (see neighbors.c). So the file is included here unchanged, with the kernel
// and Node-API replaced by stand-ins, and is fed tables built from the system's own
// structs: well-formed ones, with the rows it must produce, then cut short and corrupted
// ones, which must do no harm.
//
// scripts/build-neighbors.mjs builds this with AddressSanitizer and
// UndefinedBehaviorSanitizer and runs it whenever the module is built, and on --check.
// Everything past the end of the kernel's answer is poisoned, so reading it fails the run.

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
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <unistd.h>

#if defined(__has_feature) && __has_feature(address_sanitizer)
#include <sanitizer/asan_interface.h>
#define SANITIZED 1
#else
#define ASAN_POISON_MEMORY_REGION(address, size) ((void)(address), (void)(size))
#define SANITIZED 0
#endif

static void fail(const char *what) {
    fprintf(stderr, "[neighbors] self-test FAILED: %s\n", what);
    exit(1);
}

// MARK: The kernel's stand-in

static const char *kernel_table;
static size_t kernel_length;
/// Size queries that still report an empty table: it grew before it was read.
static int kernel_understates;
/// Reads that fail for lack of room whatever the buffer.
static int kernel_refuses;
/// The size query itself fails.
static int kernel_fails;
/// The read fails, and not for lack of room.
static int kernel_fails_read;
/// Reads attempted since it was last cleared.
static int kernel_reads;

static int fake_sysctl(int *name, u_int count, void *old, size_t *old_length, void *new, size_t new_length) {
    // Only this request returns the neighbours; a tool run from a terminal could not
    // tell a wrong one, since it gets an empty table either way.
    static const int REQUEST[] = {CTL_NET, PF_ROUTE, 0, AF_INET, NET_RT_FLAGS, RTF_LLINFO};
    if (count != sizeof REQUEST / sizeof REQUEST[0] || memcmp(name, REQUEST, sizeof REQUEST) != 0) fail("a sysctl request other than the one for the IPv4 neighbour table");
    if (new != NULL || new_length != 0) fail("a sysctl request that writes");
    if (old == NULL) {
        if (kernel_fails) {
            errno = EPERM;
            return -1;
        }
        *old_length = kernel_understates > 0 ? 0 : kernel_length;
        if (kernel_understates > 0) kernel_understates--;
        return 0;
    }
    size_t capacity = *old_length;
    kernel_reads++;
    if (kernel_fails_read) {
        errno = EPERM;
        return -1;
    }
    if (kernel_refuses > 0 || capacity < kernel_length) {
        if (kernel_refuses > 0) kernel_refuses--;
        // Like the kernel: what fits is copied, and the call fails.
        memcpy(old, kernel_table, capacity < kernel_length ? capacity : kernel_length);
        errno = ENOMEM;
        return -1;
    }
    memcpy(old, kernel_table, kernel_length);
    *old_length = kernel_length;
    ASAN_POISON_MEMORY_REGION((char *)old + kernel_length, capacity - kernel_length);
    return 0;
}

static long allocations;
static int allocation_fails;

static void *counted_malloc(size_t size) {
    if (allocation_fails) return NULL;
    allocations++;
    return malloc(size);
}

static void counted_free(void *pointer) {
    if (pointer != NULL) allocations--;
    free(pointer);
}

/// Interfaces 1 to 9 exist and are called en1 to en9.
static char *fake_if_indextoname(unsigned int index, char *name) {
    if (index == 0 || index > 9) {
        errno = ENXIO;
        return NULL;
    }
    snprintf(name, IF_NAMESIZE, "en%u", index);
    return name;
}

#define sysctl fake_sysctl
#define malloc counted_malloc
#define free counted_free
#define if_indextoname fake_if_indextoname
#include "neighbors.c"
#undef sysctl
#undef malloc
#undef free
#undef if_indextoname

// MARK: Node-API's stand-in

enum { LIST = 1, ROW, TEXT, FUNCTION, EXPORTS };

struct napi_value__ {
    int kind;
    char text[64];
};

struct row {
    char ip[64], mac[64], interface[64];
    int fields;
};

static struct row rows[MAX_ENTRIES + 8];
static uint32_t rows_made, rows_listed;
static struct napi_value__ list_value = {LIST, ""}, row_value = {ROW, ""}, text_value = {TEXT, ""};
static struct napi_value__ function_value = {FUNCTION, ""}, exports_value = {EXPORTS, ""};
static napi_callback registered;
static int exported;
/// The call, counted from the last reset, that fails (0: none does).
static long api_calls, api_fails_at;

static int api_fails(void) {
    return ++api_calls == api_fails_at;
}

napi_status napi_create_array(napi_env env, napi_value *result) {
    (void)env;
    if (api_fails()) return 9;
    *result = &list_value;
    return 0;
}

napi_status napi_create_object(napi_env env, napi_value *result) {
    (void)env;
    if (api_fails()) return 9;
    if (rows_made == sizeof rows / sizeof rows[0]) fail("more rows than MAX_ENTRIES allows");
    memset(&rows[rows_made++], 0, sizeof rows[0]);
    *result = &row_value;
    return 0;
}

napi_status napi_create_string_utf8(napi_env env, const char *text, size_t length, napi_value *result) {
    (void)env;
    if (api_fails()) return 9;
    if (length >= sizeof text_value.text) fail("a string longer than any address or interface name");
    memcpy(text_value.text, text, length);
    text_value.text[length] = '\0';
    if (strlen(text_value.text) != length) fail("a string with a NUL inside");
    *result = &text_value;
    return 0;
}

napi_status napi_set_named_property(napi_env env, napi_value object, const char *name, napi_value value) {
    (void)env;
    if (api_fails()) return 9;
    if (object->kind == EXPORTS) {
        if (strcmp(name, "neighbors") != 0 || value->kind != FUNCTION) fail("something other than neighbors() was exported");
        exported = 1;
        return 0;
    }
    if (object->kind != ROW || value->kind != TEXT || rows_made == 0) fail("a property set on something that is not a row");
    struct row *row = &rows[rows_made - 1];
    char *field = strcmp(name, "ip") == 0 ? row->ip : strcmp(name, "mac") == 0 ? row->mac : strcmp(name, "interface") == 0 ? row->interface : NULL;
    if (field == NULL) fail("a property that is not ip, mac or interface");
    memcpy(field, value->text, sizeof value->text);
    row->fields++;
    return 0;
}

napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value) {
    (void)env;
    if (api_fails()) return 9;
    if (object->kind != LIST || value->kind != ROW) fail("something other than a row was put in the list");
    if (index != rows_listed || rows_made != rows_listed + 1) fail("a gap in the list");
    if (rows[index].fields != 3) fail("a row was listed before it was complete");
    rows_listed++;
    return 0;
}

napi_status napi_create_function(napi_env env, const char *name, size_t length, napi_callback callback, void *data, napi_value *result) {
    (void)env, (void)data;
    if (api_fails()) return 9;
    if (length != strlen("neighbors") || strncmp(name, "neighbors", length) != 0) fail("a function that is not neighbors()");
    registered = callback;
    *result = &function_value;
    return 0;
}

// MARK: Tables

struct shape {
    uint8_t ip[4];
    uint8_t family;        // of the destination
    int addresses;         // rtm_addrs
    uint8_t hardware;      // bytes of hardware address (6 for Ethernet, 0 while unresolved)
    uint8_t name;          // bytes of interface name stored before it
    uint16_t link_index;   // sdl_index
    uint16_t route_index;  // rtm_index
    uint8_t trailing;      // bytes of further addresses (a netmask) after the two
    uint8_t destination;   // sin_len of the destination (16 from the kernel)
    uint8_t gateway;       // family of the second address (AF_LINK for a neighbour)
};

/// One routing message as the kernel lays it out: header, destination, link-layer address.
static size_t put(char *out, const struct shape *shape) {
    struct sockaddr_inarp destination;
    memset(&destination, 0, sizeof destination);
    destination.sin_len = shape->destination;
    // The next address starts where this one ends, rounded up to four bytes.
    size_t step = ROUNDUP(shape->destination);
    destination.sin_family = shape->family;
    memcpy(&destination.sin_addr, shape->ip, sizeof shape->ip);

    struct sockaddr_dl link;
    memset(&link, 0, sizeof link);
    link.sdl_len = sizeof link;
    link.sdl_family = shape->gateway;
    link.sdl_index = shape->link_index;
    link.sdl_type = 6; // IFT_ETHER
    link.sdl_nlen = shape->name;
    link.sdl_alen = shape->hardware;
    for (int index = 0; index < shape->name; index++) link.sdl_data[index] = 'n';
    for (int index = 0; index < shape->hardware; index++) link.sdl_data[shape->name + index] = (char)(0xa0 + index);

    struct rt_msghdr header;
    memset(&header, 0, sizeof header);
    header.rtm_msglen = (u_short)(sizeof header + step + ROUNDUP(sizeof link) + shape->trailing);
    header.rtm_version = RTM_VERSION;
    header.rtm_type = RTM_GET;
    header.rtm_addrs = shape->addresses;
    header.rtm_index = shape->route_index;

    memset(out, 0, header.rtm_msglen);
    memcpy(out, &header, sizeof header);
    memcpy(out + sizeof header, &destination, step < sizeof destination ? step : sizeof destination);
    memcpy(out + sizeof header + step, &link, sizeof link);
    return header.rtm_msglen;
}

#define BOTH (RTA_DST | RTA_GATEWAY)

static const struct shape SHAPES[] = {
    {{192, 168, 10, 1}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK},                // a resolved neighbour
    {{192, 168, 10, 2}, AF_INET, BOTH, 0, 0, 2, 2, 0, 16, AF_LINK},                // not resolved yet: no address
    {{192, 168, 10, 3}, AF_INET, BOTH, 6, 3, 4, 2, 0, 16, AF_LINK},                // the interface name stored before the address
    {{192, 168, 10, 4}, AF_INET, RTA_DST, 6, 0, 2, 2, 0, 16, AF_LINK},             // no second address at all
    {{192, 168, 10, 5}, AF_INET, BOTH, 6, 0, 0, 5, 0, 16, AF_LINK},                // interface only in the header
    {{192, 168, 10, 6}, AF_INET, BOTH, 6, 0, 99, 99, 0, 16, AF_LINK},              // an interface that has gone
    {{192, 168, 10, 7}, AF_INET6, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK},               // not IPv4
    {{192, 168, 10, 8}, AF_INET, BOTH, 8, 0, 2, 2, 0, 16, AF_LINK},                // not an Ethernet address
    {{192, 168, 10, 9}, AF_INET, BOTH | RTA_NETMASK, 6, 0, 3, 3, 8, 16, AF_LINK},  // more addresses after the two
    {{192, 168, 10, 10}, AF_INET, BOTH, 6, 0, 2, 2, 0, 7, AF_LINK},                // a destination of odd length, padded to eight bytes
    {{192, 168, 10, 11}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_INET},               // a route through a router, not a neighbour
    {{192, 168, 10, 255}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK},              // passed on as it is; JavaScript filters
};

static const struct row EXPECTED[] = {
    {"192.168.10.1", "a0:a1:a2:a3:a4:a5", "en2", 3},  {"192.168.10.3", "a0:a1:a2:a3:a4:a5", "en4", 3},  {"192.168.10.5", "a0:a1:a2:a3:a4:a5", "en5", 3},
    {"192.168.10.6", "a0:a1:a2:a3:a4:a5", "", 3},     {"192.168.10.9", "a0:a1:a2:a3:a4:a5", "en3", 3},  {"192.168.10.10", "a0:a1:a2:a3:a4:a5", "en2", 3},
    {"192.168.10.255", "a0:a1:a2:a3:a4:a5", "en2", 3},
};

#define SHAPE_COUNT (sizeof SHAPES / sizeof SHAPES[0])
#define EXPECTED_COUNT (sizeof EXPECTED / sizeof EXPECTED[0])

/// Whether a message of this shape describes a neighbour the module must list.
static int listed(const struct shape *shape) {
    return shape->family == AF_INET && (shape->addresses & BOTH) == BOTH && shape->gateway == AF_LINK && shape->hardware == ETHER_ADDR_LEN;
}

/// Hands the table to the module the way the app does, through the function it exported.
static uint32_t read_from(const char *table, size_t length) {
    kernel_table = table;
    kernel_length = length;
    rows_made = rows_listed = 0;
    api_calls = 0;
    napi_value result = registered(NULL, NULL);
    if (result != &list_value && api_fails_at != 1) fail("neighbors() did not return its list");
    if (allocations != 0) fail("the table's buffer was not freed (or freed twice)");
    return rows_listed;
}

/// Each row a well-formed address, whatever the table was.
static void check_rows(void) {
    for (uint32_t index = 0; index < rows_listed; index++) {
        struct in_addr parsed;
        if (inet_pton(AF_INET, rows[index].ip, &parsed) != 1) fail("a row whose ip is not an IPv4 address");
        if (strlen(rows[index].mac) != 17) fail("a row whose mac is not six bytes");
        if (strlen(rows[index].interface) >= IF_NAMESIZE) fail("a row whose interface name is too long");
    }
}

static uint32_t random_state = 0x9e3779b9;

/// xorshift: the same sequence on every run.
static uint32_t next_random(void) {
    random_state ^= random_state << 13;
    random_state ^= random_state >> 17;
    random_state ^= random_state << 5;
    return random_state;
}

int main(void) {
    // A parser that stops advancing would otherwise never return, and say nothing. The
    // limit is on processor time (a run takes about a second of it), so a busy machine
    // does not trip it; the alarm is for a run that hangs without using any.
    struct rlimit limit = {60, 90};
    setrlimit(RLIMIT_CPU, &limit);
    alarm(900);
    if (napi_register_module_v1(NULL, &exports_value) != &exports_value || !exported || registered == NULL) fail("the module did not export neighbors()");
    if (node_api_module_get_api_version_v1() != 8) fail("unexpected Node-API version");

    static char table[SHAPE_COUNT * 256];
    size_t length = 0;
    size_t ends[SHAPE_COUNT];
    for (size_t index = 0; index < SHAPE_COUNT; index++) {
        length += put(table + length, &SHAPES[index]);
        ends[index] = length;
    }

    // Well-formed: exactly the rows expected.
    if (read_from(table, length) != EXPECTED_COUNT) fail("a well-formed table gave the wrong number of rows");
    for (size_t index = 0; index < EXPECTED_COUNT; index++) {
        if (strcmp(rows[index].ip, EXPECTED[index].ip) != 0 || strcmp(rows[index].mac, EXPECTED[index].mac) != 0 || strcmp(rows[index].interface, EXPECTED[index].interface) != 0) {
            fprintf(stderr, "row %zu: %s %s [%s]\n", index, rows[index].ip, rows[index].mac, rows[index].interface);
            fail("a well-formed table gave a wrong row");
        }
    }
    if (read_from(table, 0) != 0) fail("an empty table gave rows");

    // Cut short at every length: the rows of the messages that are whole, nothing else.
    for (size_t cut = 0; cut <= length; cut++) {
        uint32_t whole = 0;
        for (size_t index = 0; index < SHAPE_COUNT && ends[index] <= cut; index++) whole += listed(&SHAPES[index]);
        if (read_from(table, cut) != whole) fail("a table cut short gave rows of an incomplete message");
        check_rows();
    }

    // A last message that is itself shorter than what it announces: a row only when the
    // whole hardware address is still inside it.
    for (size_t index = 0; index < SHAPE_COUNT; index++) {
        const struct shape *shape = &SHAPES[index];
        static char pair[768];
        static const struct shape BEFORE = {{10, 9, 9, 1}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK};
        static const struct shape AFTER = {{10, 9, 9, 2}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK};
        size_t first = put(pair, &BEFORE);
        size_t full = put(pair + first, shape);
        size_t step = ROUNDUP(shape->destination);
        for (size_t kept = sizeof(struct rt_msghdr); kept < full; kept++) {
            put(pair + first, shape);
            u_short announced = (u_short)kept;
            memcpy(pair + first + offsetof(struct rt_msghdr, rtm_msglen), &announced, sizeof announced);
            size_t addresses = kept - sizeof(struct rt_msghdr);
            int inside = addresses >= sizeof(struct sockaddr_in) && addresses >= step + offsetof(struct sockaddr_dl, sdl_data) + shape->name + ETHER_ADDR_LEN;
            if (read_from(pair, first + kept) != 1u + (uint32_t)(listed(shape) && inside)) fail("a short message gave a row it does not hold, or lost one it does");
            check_rows();

            // The same short message with a whole one after it: its end is its own, not
            // the table's, and the messages after it are still read.
            size_t after = put(pair + first + kept, &AFTER);
            if (read_from(pair, first + kept + after) != 2u + (uint32_t)(listed(shape) && inside)) fail("a short message hid the one after it, or borrowed from it");
            if (strcmp(rows[rows_listed - 1].ip, "10.9.9.2") != 0) fail("the message after a short one was not read as it is");

            // And with the rest of itself still there, as if its length had been misreported:
            // what lies past the announced length is not part of the message.
            put(pair + first, shape);
            memcpy(pair + first + offsetof(struct rt_msghdr, rtm_msglen), &announced, sizeof announced);
            read_from(pair, first + full);
            check_rows();
            int found = 0;
            char address[INET_ADDRSTRLEN];
            snprintf(address, sizeof address, "%u.%u.%u.%u", shape->ip[0], shape->ip[1], shape->ip[2], shape->ip[3]);
            for (uint32_t row = 1; row < rows_listed; row++) found |= strcmp(rows[row].ip, address) == 0;
            if (found != (listed(shape) && inside)) fail("a message was read past the length it announces");
        }
    }

    // Corrupted: any byte set to telling values, then several bytes at random, sometimes cut short too.
    static const uint8_t VALUES[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 15, 16, 17, 18, 20, 0x7f, 0x80, 0xfe, 0xff};
    static char work[sizeof table];
    unsigned long corrupted = 0;
    for (size_t position = 0; position < length; position++) {
        for (size_t value = 0; value < sizeof VALUES; value++) {
            memcpy(work, table, length);
            work[position] = (char)VALUES[value];
            read_from(work, length);
            check_rows();
            corrupted++;
        }
    }
    for (int round = 0; round < 150000; round++) {
        memcpy(work, table, length);
        for (uint32_t changes = 1 + next_random() % 6; changes > 0; changes--) work[next_random() % length] = (char)next_random();
        read_from(work, next_random() % 4 == 0 ? next_random() % (length + 1) : length);
        check_rows();
        corrupted++;
    }
    // Nothing but noise.
    for (int round = 0; round < 20000; round++) {
        size_t noise = next_random() % sizeof work;
        for (size_t index = 0; index < noise; index++) work[index] = (char)next_random();
        read_from(work, noise);
        check_rows();
        corrupted++;
    }

    // More neighbours than the module will list.
    static char large[(MAX_ENTRIES + 200) * 128];
    size_t large_length = 0;
    for (int index = 0; index < MAX_ENTRIES + 200; index++) {
        struct shape shape = {{10, (uint8_t)(index >> 8), (uint8_t)index, 9}, AF_INET, BOTH, 6, 0, 2, 2, 0, 16, AF_LINK};
        large_length += put(large + large_length, &shape);
    }
    if (read_from(large, large_length) != MAX_ENTRIES) fail("the list was not capped at MAX_ENTRIES");

    // The table grows between asking for its size and reading it: asked again.
    kernel_understates = 1;
    if (read_from(table, length) != EXPECTED_COUNT) fail("a table that grew was not read again");
    kernel_refuses = 2;
    if (read_from(table, length) != EXPECTED_COUNT) fail("a refused read was not tried again");
    // ... but not for ever.
    kernel_refuses = 1000;
    if (read_from(table, length) != 0) fail("a table that never fits gave rows");
    kernel_refuses = 0;
    kernel_fails = 1;
    if (read_from(table, length) != 0) fail("a failing sysctl gave rows");
    kernel_fails = 0;
    kernel_fails_read = 1;
    kernel_reads = 0;
    if (read_from(table, length) != 0) fail("a failing read gave rows");
    if (kernel_reads != 1) fail("a read that failed for another reason than room was tried again");
    kernel_fails_read = 0;
    allocation_fails = 1;
    if (read_from(table, length) != 0) fail("rows without memory to read the table into");
    allocation_fails = 0;

    // Every Node-API call failing in turn: no half-made row in the list, nothing leaked.
    read_from(table, length);
    long calls = api_calls;
    for (api_fails_at = 1; api_fails_at <= calls; api_fails_at++) {
        if (read_from(table, length) >= EXPECTED_COUNT) fail("a failed Node-API call went unnoticed");
        check_rows();
    }
    api_fails_at = 0;
    if (read_from(table, length) != EXPECTED_COUNT) fail("the module did not recover after failed calls");

    printf("[neighbors] self-test passed: %zu message shapes, %zu truncations, %lu corrupted tables, %ld failing calls%s\n", SHAPE_COUNT, length + 1, corrupted,
           calls, SANITIZED ? ", under AddressSanitizer" : " (without AddressSanitizer)");
    return 0;
}
