// Local macOS window controls. AX actions target an element in the chosen app, never the global keyboard or mouse.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CommonCrypto/CommonDigest.h>

static void fail(NSString *message) {
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(1);
}

static id attribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static NSString *text(id value, NSUInteger limit) {
    if (![value isKindOfClass:NSString.class]) return @"";
    return [value substringToIndex:MIN([value length], limit)];
}

static NSArray *apps(void) {
    NSMutableArray *items = [NSMutableArray array];
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.activationPolicy != NSApplicationActivationPolicyRegular || !app.bundleIdentifier || app.isTerminated) continue;
        [items addObject:@{@"name":app.localizedName ?: app.bundleIdentifier, @"bundle":app.bundleIdentifier, @"pid":@(app.processIdentifier)}];
    }
    return items;
}

static void visit(AXUIElementRef element, NSMutableArray *rows, NSMutableArray *elements, NSUInteger depth) {
    if (depth > 14 || rows.count >= 220) return;
    NSString *role = text(attribute(element, kAXRoleAttribute), 80);
    NSString *subrole = text(attribute(element, kAXSubroleAttribute), 80);
    if ([subrole localizedCaseInsensitiveContainsString:@"secure"] || [role localizedCaseInsensitiveContainsString:@"password"]) return;
    NSString *name = text(attribute(element, kAXTitleAttribute), 160);
    if (!name.length) name = text(attribute(element, kAXDescriptionAttribute), 160);
    CFArrayRef actions = NULL;
    AXUIElementCopyActionNames(element, &actions);
    BOOL press = [CFBridgingRelease(actions) containsObject:(__bridge NSString *)kAXPressAction];
    Boolean settable = false;
    if ([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXTextArea"])
        AXUIElementIsAttributeSettable(element, kAXValueAttribute, &settable);
    NSString *value = text(attribute(element, kAXValueAttribute), 500);
    [rows addObject:@{@"id":@(rows.count), @"role":role, @"name":name, @"value":value, @"press":@(press), @"set":@(settable)}];
    [elements addObject:(__bridge id)element];
    for (id child in attribute(element, kAXChildrenAttribute)) {
        if (rows.count >= 220) break;
        visit((__bridge AXUIElementRef)child, rows, elements, depth + 1);
    }
}

static id perform(NSDictionary *request) {
    NSString *operation = request[@"operation"];
    if ([operation isEqual:@"apps"]) return apps();
    if ([operation isEqual:@"access-status"]) return @{@"trusted":@(AXIsProcessTrusted())};
    if ([operation isEqual:@"permission"]) {
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt:@YES};
        return @{ @"trusted":@(AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options)) };
    }
    if (!AXIsProcessTrusted()) fail(@"Allow Accessibility access in System Settings, then try again.");
    pid_t pid = [request[@"pid"] intValue];
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (!app || ![app.bundleIdentifier isEqual:request[@"bundle"]]) fail(@"This app closed. Choose the app again.");
    id owner = CFBridgingRelease(AXUIElementCreateApplication(pid));
    AXUIElementRef root = (__bridge AXUIElementRef)owner;
    AXUIElementSetMessagingTimeout(root, 1.0);
    NSArray *windows = attribute(root, kAXWindowsAttribute);
    if (!windows.count) fail(@"Open a window in the selected app first.");
    NSMutableArray *rows = [NSMutableArray array], *elements = [NSMutableArray array];
    visit((__bridge AXUIElementRef)windows.firstObject, rows, elements, 0);
    NSData *data = [NSJSONSerialization dataWithJSONObject:rows options:NSJSONWritingSortedKeys error:nil];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSString *revision = [[NSData dataWithBytes:digest length:sizeof(digest)] base64EncodedStringWithOptions:0];
    if ([operation isEqual:@"inspect"]) return @{@"revision":revision, @"controls":rows};
    if (![revision isEqual:request[@"revision"]]) fail(@"The window changed. Inspect it again before acting.");
    NSUInteger index = [request[@"id"] unsignedIntegerValue];
    if (!request[@"id"] || index >= rows.count) fail(@"Choose a control from the current window.");
    AXUIElementRef element = (__bridge AXUIElementRef)elements[index];
    AXError error = kAXErrorActionUnsupported;
    if ([operation isEqual:@"press"] && [rows[index][@"press"] boolValue]) error = AXUIElementPerformAction(element, kAXPressAction);
    if ([operation isEqual:@"set"] && [rows[index][@"set"] boolValue] && [request[@"text"] isKindOfClass:NSString.class])
        error = AXUIElementSetAttributeValue(element, kAXValueAttribute, (__bridge CFStringRef)request[@"text"]);
    if (error != kAXErrorSuccess) fail(@"The app did not accept this action.");
    return @{@"completed":@YES};
}

int main(void) {
    @autoreleasepool {
        NSData *data = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
        if (data.length > 65536) fail(@"Request too large.");
        NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![request isKindOfClass:NSDictionary.class]) fail(@"Invalid request.");
        NSData *output = [NSJSONSerialization dataWithJSONObject:perform(request) options:0 error:nil];
        [NSFileHandle.fileHandleWithStandardOutput writeData:output];
    }
    return 0;
}
