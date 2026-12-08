#pragma once

#include <StegoHighlights/HybridStegoHighlightsSpec.hpp>

namespace margelo::nitro::app::stegohighlights {

class HybridStegoHighlights : public HybridStegoHighlightsSpec {
public:
  HybridStegoHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::app::stegohighlights
