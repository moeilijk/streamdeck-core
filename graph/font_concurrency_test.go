package graph

import (
	"fmt"
	"image"
	"image/color"
	"sync"
	"testing"

	"golang.org/x/image/font"
	"golang.org/x/image/math/fixed"
)

// The faces of a manager are cached per size and reach several goroutines:
// the clock, the idle tiles and the tile updates all draw with them. A
// truetype face keeps one glyph buffer and one glyph cache, so unguarded use
// from two goroutines panics ("index out of range" in loadSimple) or measures
// a wrong width.
func TestSharedFaceIsSafeForConcurrentUse(t *testing.T) {
	m := &FontFaceManager{fontData: condensedFontData, fontCache: make(map[float64]font.Face)}
	face, err := m.GetFaceOfSize(20)
	if err != nil {
		t.Fatal(err)
	}
	texts := []string{"SVĒTD", "12:34", "WED 03 DEC", "88%", "5216 MB", "Ünïcödé", "@#&W", "illi"}
	want := make([]fixed.Int26_6, len(texts))
	for i, txt := range texts {
		want[i] = font.MeasureString(face, txt)
	}

	var wg sync.WaitGroup
	problems := make(chan string, len(texts)*2)
	for i, txt := range texts {
		for _, draw := range []bool{false, true} {
			wg.Add(1)
			go func(i int, txt string, draw bool) {
				defer wg.Done()
				defer func() {
					if r := recover(); r != nil {
						problems <- fmt.Sprintf("panic for %q: %v", txt, r)
					}
				}()
				img := image.NewRGBA(image.Rect(0, 0, 144, 40))
				for n := 0; n < 2000; n++ {
					if draw {
						d := &font.Drawer{Dst: img, Src: image.NewUniform(color.White), Face: face, Dot: fixed.P(2, 30)}
						d.DrawString(txt)
						continue
					}
					if got := font.MeasureString(face, txt); got != want[i] {
						problems <- fmt.Sprintf("%q measures %v, alone it measures %v", txt, got, want[i])
						return
					}
				}
			}(i, txt, draw)
		}
	}
	wg.Wait()
	close(problems)
	for p := range problems {
		t.Error(p)
	}
}

// A glyph that one goroutine got must not change when another goroutine
// draws: the mask is the goroutine's own copy, not a view on the cache.
func TestGlyphMaskIsACopy(t *testing.T) {
	m := &FontFaceManager{fontData: condensedFontData, fontCache: make(map[float64]font.Face)}
	face, err := m.GetFaceOfSize(20)
	if err != nil {
		t.Fatal(err)
	}
	dr, mask, maskp, _, ok := face.Glyph(fixed.P(0, 30), 'W')
	if !ok {
		t.Fatal("no glyph for W")
	}
	snapshot := func() []uint32 {
		var out []uint32
		for y := 0; y < dr.Dy(); y++ {
			for x := 0; x < dr.Dx(); x++ {
				_, _, _, a := mask.At(maskp.X+x, maskp.Y+y).RGBA()
				out = append(out, a)
			}
		}
		return out
	}
	before := snapshot()
	// More glyphs than the cache of the face holds, so the entry is reused.
	for r := rune(0x21); r < 0x250; r++ {
		face.Glyph(fixed.P(0, 30), r)
	}
	after := snapshot()
	for i := range before {
		if before[i] != after[i] {
			t.Fatalf("the mask of W changed after other glyphs were drawn (pixel %d: %d -> %d)", i, before[i], after[i])
		}
	}
}
