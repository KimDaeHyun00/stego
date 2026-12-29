#pragma once

#include <react/renderer/components/StegoSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/StegoSourceTextSpec/Props.h>
#include <react/renderer/components/StegoSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char StegoSourceTextRunComponentName[];

using StegoSourceTextRunShadowNode =
    ConcreteViewShadowNode<StegoSourceTextRunComponentName, StegoSourceTextRunProps,
                           StegoSourceTextRunEventEmitter, StegoSourceTextRunState>;
} // namespace facebook::react
