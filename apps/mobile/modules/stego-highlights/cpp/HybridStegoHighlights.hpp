#pragma once

#include "HybridStegoHighlightsSpec.hpp"

namespace margelo::nitro::stegohighlights {

class HybridStegoHighlights : public HybridStegoHighlightsSpec {
public:
  HybridStegoHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::stegohighlights
