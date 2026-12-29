#pragma once

#include "StegoSourceTextRunShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using StegoSourceTextRunComponentDescriptor =
    ConcreteComponentDescriptor<StegoSourceTextRunShadowNode>;

void StegoSourceTextRunSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
