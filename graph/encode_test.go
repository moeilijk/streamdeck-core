package graph

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"
)

func encodeTestGraph(t testing.TB) *Graph {
	t.Helper()
	ttf, err := os.ReadFile("../pi/DejaVuSans-Bold.ttf")
	if err != nil {
		t.Fatalf("read plugin font: %v", err)
	}
	GetSharedFontFaceManager().SetFontData(ttf)
	g := NewGraph(72, 72, 0, 100, &color.RGBA{0, 160, 0, 255}, &color.RGBA{0, 80, 0, 255}, &color.RGBA{A: 255})
	g.SetLabel(0, "CPU Core #3", 19, &color.RGBA{183, 183, 183, 255})
	g.SetLabel(1, "42%", 44, &color.RGBA{255, 255, 255, 255})
	for i := 0; i < 72; i++ {
		g.Update(float64((i * 37) % 100))
	}
	return g
}

func bytesPerRun(run func()) int64 {
	return testing.Benchmark(func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			run()
		}
	}).AllocedBytesPerOp()
}

// A tile is sent an image every poll. Writing one takes the memory of the
// image itself, not a compressor built anew for it: that was three quarters
// of a megabyte an image, for every tile, every second.
func TestWritingATileImageBuildsNoCompressor(t *testing.T) {
	g := encodeTestGraph(t)
	const most = 64 << 10
	if n := bytesPerRun(func() { _, _ = g.EncodePNG() }); n > most {
		t.Errorf("EncodePNG allocates %d bytes an image, want at most %d", n, most)
	}
	var buf bytes.Buffer
	if n := bytesPerRun(func() { buf.Reset(); _ = WriteTilePNG(&buf, g.img) }); n > most {
		t.Errorf("WriteTilePNG allocates %d bytes an image, want at most %d", n, most)
	}
	if n := bytesPerRun(func() { buf.Reset(); _ = WritePNG(&buf, g.img) }); n > most {
		t.Errorf("WritePNG allocates %d bytes an image, want at most %d", n, most)
	}
}

// The images are the bytes an encoder without kept buffers writes.
func TestWrittenImagesAreUnchanged(t *testing.T) {
	g := encodeTestGraph(t)
	for _, c := range []struct {
		name  string
		write func(*bytes.Buffer) error
		plain *png.Encoder
	}{
		{"WriteTilePNG", func(b *bytes.Buffer) error { return WriteTilePNG(b, g.img) }, &png.Encoder{CompressionLevel: png.BestSpeed}},
		{"WritePNG", func(b *bytes.Buffer) error { return WritePNG(b, g.img) }, &png.Encoder{}},
	} {
		var want bytes.Buffer
		if err := c.plain.Encode(&want, g.img); err != nil {
			t.Fatal(err)
		}
		for pass := 0; pass < 3; pass++ {
			var got bytes.Buffer
			if err := c.write(&got); err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got.Bytes(), want.Bytes()) {
				t.Errorf("%s, pass %d: %d bytes that differ from the %d of a plain encoder", c.name, pass, got.Len(), want.Len())
			}
		}
	}
}

// Drawn hands over the image EncodePNG writes, and leaves the plot as it was.
func TestDrawnIsTheImageEncodePNGWrites(t *testing.T) {
	g := encodeTestGraph(t)
	before := append([]byte(nil), g.img.Pix...)
	b, err := g.EncodePNG()
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	want, ok := decoded.(*image.RGBA)
	if !ok {
		t.Fatalf("EncodePNG decodes to %T, want *image.RGBA", decoded)
	}
	var got []byte
	g.Drawn(func(img *image.RGBA) { got = append(got, img.Pix...) })
	if !bytes.Equal(got, want.Pix) {
		t.Error("Drawn gives other pixels than EncodePNG writes")
	}
	if bytes.Equal(got, before) {
		t.Error("Drawn gives the plot without its labels")
	}
	if !bytes.Equal(g.img.Pix, before) {
		t.Error("the plot has changed after Drawn")
	}
}
