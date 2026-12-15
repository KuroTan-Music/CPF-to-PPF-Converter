#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <node_api.h>
#include <limits.h>

@interface CPFPromiseTarget : NSObject
@property NSRect dropRect;
@property BOOL enabled;
@property (copy) NSString *directory;
@property napi_threadsafe_function callback;
@property (weak) NSWindow *window;
@end

@implementation CPFPromiseTarget
- (void)dealloc {
    if (_callback) napi_release_threadsafe_function(_callback, napi_tsfn_release);
}
@end

static char targetKey;
static __weak CPFPromiseTarget *activeTarget;


static void SendResult(napi_env env, napi_value callback, void *context, void *data) {
    NSDictionary *result = (__bridge_transfer NSDictionary *)data;
    if (!env || !callback) return;
    napi_value receiver, args[4];
    napi_get_undefined(env, &receiver);
    napi_create_string_utf8(env, [result[@"folder"] fileSystemRepresentation], NAPI_AUTO_LENGTH, &args[0]);
    napi_get_boolean(env, [result[@"started"] boolValue], &args[1]);
    NSArray<NSString *> *paths = result[@"paths"];
    napi_create_array_with_length(env, paths.count, &args[2]);
    for (NSUInteger index = 0; index < paths.count; index++) {
        napi_value value;
        napi_create_string_utf8(env, paths[index].fileSystemRepresentation, NAPI_AUTO_LENGTH, &value);
        napi_set_element(env, args[2], (uint32_t)index, value);
    }
    napi_get_boolean(env, [result[@"failed"] boolValue], &args[3]);
    napi_call_function(env, receiver, callback, 4, args, NULL);
}

static void Notify(CPFPromiseTarget *target, NSString *folder, BOOL started, NSArray *paths, BOOL failed) {
    void *data = (__bridge_retained void *)@{ @"folder": folder, @"started": @(started), @"paths": paths, @"failed": @(failed) };
    if (napi_call_threadsafe_function(target.callback, data, napi_tsfn_nonblocking) != napi_ok) {
        (void)CFBridgingRelease(data);
    }
}

static BOOL AcceptsDrop(CPFPromiseTarget *target, id<NSDraggingInfo> info) {
    if (!target.enabled || !(info.draggingSourceOperationMask & NSDragOperationCopy)) return NO;
    NSView *view = target.window.contentView;
    NSPoint point = [view convertPoint:info.draggingLocation fromView:nil];
    if (!view.isFlipped) point.y = NSHeight(view.bounds) - point.y;
    return NSPointInRect(point, target.dropRect) &&
        [info.draggingPasteboard canReadObjectForClasses:@[[NSFilePromiseReceiver class]] options:nil];
}

static BOOL ReceivePromises(CPFPromiseTarget *target, id<NSDraggingInfo> info) {
    NSArray<NSFilePromiseReceiver *> *promises = [info.draggingPasteboard
        readObjectsForClasses:@[[NSFilePromiseReceiver class]] options:nil];
    if (!promises.count) return NO;

    NSString *folder = [target.directory stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
    if (![[NSFileManager defaultManager] createDirectoryAtPath:folder withIntermediateDirectories:NO
        attributes:@{NSFilePosixPermissions: @0700} error:NULL]) {
        Notify(target, folder, NO, @[], YES);
        return NO;
    }
    Notify(target, folder, YES, @[], NO);
    NSURL *destination = [NSURL fileURLWithPath:folder isDirectory:YES];
    NSMutableArray<NSString *> *paths = [NSMutableArray array];
    __block NSUInteger remaining = 0;
    __block BOOL failed = NO;
    __block BOOL completed = NO;
    for (NSFilePromiseReceiver *promise in promises) {
        [promise receivePromisedFilesAtDestination:destination options:@{} operationQueue:NSOperationQueue.mainQueue
            reader:^(NSURL *fileURL, NSError *error) {
                if (completed) return;
                if (error) failed = YES;
                else if (fileURL.isFileURL) [paths addObject:fileURL.path];
                if (--remaining == 0) {
                    completed = YES;
                    Notify(target, folder, NO, paths, failed);
                }
            }];
        remaining += MAX(promise.fileNames.count, 1);
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (!completed) {
            completed = YES;
            Notify(target, folder, NO, paths, YES);
        }
    });
    return YES;
}

// AppKit chooses the deepest registered view. Chromium can claim a promised URL
// before the NSWindow delegate sees a drop. Handle promises at both destinations.
static void InstallHandler(Class cls, SEL selector, BOOL operation) {
    Method existing = class_getInstanceMethod(cls, selector);
    IMP original = existing ? method_getImplementation(existing) : NULL;
    IMP handler;
    const char boolMethod[] = { @encode(BOOL)[0], '@', ':', '@', 0 };
    if (operation) {
        handler = imp_implementationWithBlock(^NSDragOperation(id receiver, id<NSDraggingInfo> info) {
            if (AcceptsDrop(objc_getAssociatedObject(receiver, &targetKey), info)) return NSDragOperationCopy;
            return original ? ((NSDragOperation (*)(id, SEL, id))original)(receiver, selector, info) : NSDragOperationNone;
        });
    } else {
        handler = imp_implementationWithBlock(^BOOL(id receiver, id<NSDraggingInfo> info) {
            CPFPromiseTarget *target = objc_getAssociatedObject(receiver, &targetKey);
            if (AcceptsDrop(target, info)) {
                return selector == @selector(prepareForDragOperation:) || ReceivePromises(target, info);
            }
            return original ? ((BOOL (*)(id, SEL, id))original)(receiver, selector, info) : NO;
        });
    }
    class_replaceMethod(cls, selector, handler, existing ? method_getTypeEncoding(existing) : operation ? "Q@:@" : boolMethod);
}

static void BindDestination(id receiver, CPFPromiseTarget *target) {
    Class cls = object_getClass(receiver);
    if (!objc_getAssociatedObject(cls, &targetKey)) {
        InstallHandler(cls, @selector(draggingEntered:), YES);
        InstallHandler(cls, @selector(draggingUpdated:), YES);
        InstallHandler(cls, @selector(prepareForDragOperation:), NO);
        InstallHandler(cls, @selector(performDragOperation:), NO);
        objc_setAssociatedObject(cls, &targetKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    objc_setAssociatedObject(receiver, &targetKey, target, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static void BindRegisteredViews(NSView *view, CPFPromiseTarget *target) {
    if (view.registeredDraggedTypes.count && [view respondsToSelector:@selector(performDragOperation:)] &&
        objc_getAssociatedObject(view, &targetKey) != target) {
        BindDestination(view, target);
        NSMutableOrderedSet *types = [NSMutableOrderedSet orderedSetWithArray:view.registeredDraggedTypes];
        [types addObjectsFromArray:NSFilePromiseReceiver.readableDraggedTypes];
        [view registerForDraggedTypes:types.array];
    }
    for (NSView *child in view.subviews) BindRegisteredViews(child, target);
}

static napi_value Attach(napi_env env, napi_callback_info info) {
    size_t count = 3;
    napi_value args[3];
    int32_t windowNumber;
    size_t length;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 3 ||
        napi_get_value_int32(env, args[0], &windowNumber) != napi_ok ||
        napi_get_value_string_utf8(env, args[1], NULL, 0, &length) != napi_ok || length >= PATH_MAX) {
        napi_throw_type_error(env, NULL, "Invalid file promise target");
        return NULL;
    }
    NSWindow *window = [NSApp windowWithWindowNumber:windowNumber];
    id delegate = window.delegate;
    if (!delegate || activeTarget) {
        napi_throw_error(env, NULL, "Could not attach the file promise target");
        return NULL;
    }
    char directory[PATH_MAX];
    napi_get_value_string_utf8(env, args[1], directory, sizeof(directory), NULL);
    napi_value label;
    napi_create_string_utf8(env, "CPF file promises", NAPI_AUTO_LENGTH, &label);
    napi_threadsafe_function callback;
    if (napi_create_threadsafe_function(env, args[2], NULL, label, 0, 1, NULL, NULL, NULL, SendResult, &callback) != napi_ok) {
        napi_throw_type_error(env, NULL, "Invalid file promise callback");
        return NULL;
    }
    napi_unref_threadsafe_function(env, callback);

    CPFPromiseTarget *target = [CPFPromiseTarget new];
    target.callback = callback;
    target.window = window;
    target.directory = [[NSFileManager defaultManager] stringWithFileSystemRepresentation:directory length:length];
    BindDestination(delegate, target);
    activeTarget = target;
    [window registerForDraggedTypes:NSFilePromiseReceiver.readableDraggedTypes];
    return NULL;
}

static napi_value SetRegion(napi_env env, napi_callback_info info) {
    size_t count = 5;
    napi_value args[5];
    double values[4];
    bool enabled;
    if (!activeTarget || napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 5) return NULL;
    for (int index = 0; index < 4; index++) {
        if (napi_get_value_double(env, args[index], &values[index]) != napi_ok) return NULL;
    }
    if (napi_get_value_bool(env, args[4], &enabled) != napi_ok) return NULL;
    activeTarget.dropRect = NSMakeRect(values[0], values[1], values[2], values[3]);
    activeTarget.enabled = enabled;
    BindRegisteredViews(activeTarget.window.contentView, activeTarget);
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        { .utf8name = "attach", .method = Attach },
        { .utf8name = "setRegion", .method = SetRegion },
    };
    napi_define_properties(env, exports, 2, methods);
    return exports;
}
