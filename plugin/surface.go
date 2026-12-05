package plugin

import "strings"

// A tile draws on a surface: a key, or a page of a Dial Carousel. The tile
// code is the same for both. What differs is the size and where the text of
// a reading stands by default.
type surface struct {
	width, height int
	// Baselines of the title, the value and the line under the value of a
	// tile that shows one value over a graph (Reading, Derived).
	titleY, valueY, alertY uint
	// Font sizes when the tile sets none.
	titleFont, valueFont float64
	// alertFont is the size of the line under the value. 0 follows the value.
	alertFont float64
	dialPage  bool
}

var (
	keySurface  = surface{width: tileWidth, height: tileHeight, titleY: 19, valueY: valueBaseline, alertY: 56, titleFont: defaultLabelFontSize, valueFont: defaultLabelFontSize}
	pageSurface = surface{width: dialWidth, height: dialHeight, titleY: 24, valueY: 58, alertY: 82, titleFont: 14, valueFont: 18, alertFont: defaultLabelFontSize, dialPage: true}
)

// surfaceOf is the surface the tile on a context draws on.
func surfaceOf(ctx string) surface {
	if _, _, ok := splitDialPageContext(ctx); ok {
		return pageSurface
	}
	return keySurface
}

// dialPageMark stands between the context of a dial and the id of a page in
// the context of the tile that page is.
const dialPageMark = "|dial|page|"

// dialPageContext is the context of the tile that is a page of a dial.
// Stream Deck does not know it: what the plugin sends to it goes to the dial
// (see the Redirect functions of the plugin).
func dialPageContext(dialCtx, pageID string) string {
	return dialCtx + dialPageMark + pageID
}

// splitDialPageContext takes the context of a page apart.
func splitDialPageContext(ctx string) (dialCtx, pageID string, ok bool) {
	i := strings.Index(ctx, dialPageMark)
	if i < 0 {
		return "", "", false
	}
	return ctx[:i], ctx[i+len(dialPageMark):], true
}

// alertFontFor is the size of the line under the value for a value size.
func (sf surface) alertFontFor(valueFont float64) float64 {
	if sf.alertFont > 0 {
		return sf.alertFont
	}
	return valueFont
}

// scale turns a measure of a key into the measure of this surface, by height.
func (sf surface) scale(v float64) float64 {
	return v * float64(sf.height) / float64(tileHeight)
}

func (sf surface) scaleInt(v int) int {
	return int(sf.scale(float64(v)) + 0.5)
}

// orKey is the surface itself, or the key for a state that names none.
func (sf surface) orKey() surface {
	if sf.width == 0 || sf.height == 0 {
		return keySurface
	}
	return sf
}
