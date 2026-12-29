#import "StegoSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "StegoSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/StegoSourceTextSpec/Props.h>
#import <react/renderer/components/StegoSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface StegoSourceTextRun () <RCTStegoSourceTextRunViewProtocol>

@end

@implementation StegoSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      StegoSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const StegoSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<StegoSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<StegoSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> StegoSourceTextRunCls(void) {
  return StegoSourceTextRun.class;
}

@end
