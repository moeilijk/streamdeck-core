package plugin

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/draw"
	"image/png"
	"strings"
	"testing"
)

// Stream Deck takes in the image of every tile every poll, and an inspector
// that opens meanwhile waits for it. A tile is sent its image compressed: a
// Reading tile with a graph and its texts is a few KB, not the 16 KB of its
// pixels. The picture is the same one.
func TestATileIsSentItsImageCompressed(t *testing.T) {
	d, rec := benchDeckTB(t)
	if _, err := d.ShowTile(ReadingTile, "r", benchReading); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 80; i++ {
		d.InvalidateSources()
		d.Render("r")
	}
	evs := rec.Take()
	url := evs[len(evs)-1].Payload.Image
	if !strings.HasPrefix(url, "data:image/png;base64,") {
		t.Fatalf("the last message has no image: %.40q", url)
	}
	const most = 6 * 1024
	if len(url) > most {
		t.Fatalf("the image of a Reading tile is sent as %d bytes, want at most %d", len(url), most)
	}
	raw, err := base64.StdEncoding.DecodeString(url[strings.Index(url, ",")+1:])
	if err != nil {
		t.Fatal(err)
	}
	sent, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	var plain bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.NoCompression}).Encode(&plain, sent); err != nil {
		t.Fatal(err)
	}
	again, err := png.Decode(&plain)
	if err != nil {
		t.Fatal(err)
	}
	a, b := image.NewRGBA(sent.Bounds()), image.NewRGBA(again.Bounds())
	draw.Draw(a, a.Bounds(), sent, image.Point{}, draw.Src)
	draw.Draw(b, b.Bounds(), again, image.Point{}, draw.Src)
	if sent.Bounds().Dx() != 72 || !bytes.Equal(a.Pix, b.Pix) {
		t.Fatalf("the image sent is %v and differs from its own pixels written plain", sent.Bounds())
	}
}
