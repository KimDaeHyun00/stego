#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface StegoSourceTextManager : RCTViewManager
@end

@implementation StegoSourceTextManager

RCT_EXPORT_MODULE(StegoSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface StegoSourceTextRunManager : RCTViewManager
@end

@implementation StegoSourceTextRunManager

RCT_EXPORT_MODULE(StegoSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
