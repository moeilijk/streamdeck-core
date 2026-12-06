package graph

import (
	_ "embed"
	"golang.org/x/image/font"
)

//go:embed fonts/RobotoCondensed-Bold.ttf
var condensedFontData []byte

var condensedFontManager = &FontFaceManager{fontData: condensedFontData, fontCache: make(map[float64]font.Face)}

// SetCondensedFont selects Roboto Condensed Bold; false preserves DejaVu Sans Bold.
func (g *Graph) SetCondensedFont(enabled bool) { g.condensedFont = enabled }

// SetTextShadow enables a soft oval backdrop using the configured text stroke color.
// It is independent of the existing outline option.
func (g *Graph) SetTextShadow(enabled bool) { g.textShadow = enabled }

// FontManagerFor is the manager of the font a tile draws its text with:
// Roboto Condensed Bold when condensed, else the font of the plugin.
func FontManagerFor(condensed bool) *FontFaceManager {
	if condensed {
		return condensedFontManager
	}
	return shared().fontFaceManager
}

// LineAdvance is the distance in pixels between the baselines of two lines
// of a face with this line height, at this line spacing (0 = 1).
func LineAdvance(lineHeight int, spacing float64) int { return lineAdvance(lineHeight, spacing) }
