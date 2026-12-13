package faces

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"math"

	ort "github.com/yalue/onnxruntime_go"
	"golang.org/x/image/draw"
)

const (
	Model         = "yunet-2026may+sface-2021dec-v1"
	Dimension     = 128
	FrameLimit    = 2 << 20
	detectionSize = 512
	alignedSize   = 112
)

var (
	ErrImage    = errors.New("use a readable JPEG or PNG under 2 MB")
	ErrNoFace   = errors.New("no face detected")
	ErrMultiple = errors.New("only one person should be in frame")
	ErrQuality  = errors.New("move closer and center your face")
	ErrBusy     = errors.New("another scan is in progress")
)

var strides = [...]int{8, 16, 32}

type Engine struct {
	gate                                                chan struct{}
	detector, recognizer                                *ort.AdvancedSession
	detectionInput, recognitionInput, recognitionOutput *ort.Tensor[float32]
	detectionOutputs                                    []*ort.Tensor[float32]
	environmentReady                                    bool
}

func New(library, detectorPath, recognizerPath string) (engine *Engine, err error) {
	e := &Engine{gate: make(chan struct{}, 1)}
	defer func() {
		if err != nil {
			e.Close()
		}
	}()

	ort.SetSharedLibraryPath(library)
	if err := ort.InitializeEnvironment(); err != nil {
		return nil, fmt.Errorf("load ONNX Runtime: %w", err)
	}
	e.environmentReady = true
	opts, err := ort.NewSessionOptions()
	if err != nil {
		return nil, err
	}
	defer opts.Destroy()
	if err := opts.SetIntraOpNumThreads(2); err != nil {
		return nil, err
	}

	e.detectionInput, err = ort.NewEmptyTensor[float32](ort.NewShape(1, 3, detectionSize, detectionSize))
	if err != nil {
		return nil, err
	}

	var names []string
	var outputs []ort.Value
	for _, output := range []struct {
		prefix   string
		channels int
	}{{"cls", 1}, {"obj", 1}, {"bbox", 4}, {"kps", 10}} {
		for _, stride := range strides {
			grid := int64(detectionSize / stride)
			tensor, err := ort.NewEmptyTensor[float32](ort.NewShape(1, grid*grid, int64(output.channels)))
			if err != nil {
				return nil, err
			}
			e.detectionOutputs = append(e.detectionOutputs, tensor)
			names = append(names, fmt.Sprintf("%s_%d", output.prefix, stride))
			outputs = append(outputs, tensor)
		}
	}
	e.detector, err = ort.NewAdvancedSession(detectorPath, []string{"input"}, names,
		[]ort.Value{e.detectionInput}, outputs, opts)
	if err != nil {
		return nil, fmt.Errorf("initialize YuNet: %w", err)
	}

	inputs, results, err := ort.GetInputOutputInfoWithOptions(recognizerPath, opts)
	if err != nil {
		return nil, fmt.Errorf("inspect SFace: %w", err)
	}
	if len(inputs) != 1 || len(results) != 1 {
		return nil, errors.New("unexpected SFace model inputs or outputs")
	}
	e.recognitionInput, err = ort.NewEmptyTensor[float32](ort.NewShape(1, 3, alignedSize, alignedSize))
	if err != nil {
		return nil, err
	}
	e.recognitionOutput, err = ort.NewEmptyTensor[float32](ort.NewShape(1, Dimension))
	if err != nil {
		return nil, err
	}
	e.recognizer, err = ort.NewAdvancedSession(recognizerPath, []string{inputs[0].Name}, []string{results[0].Name},
		[]ort.Value{e.recognitionInput}, []ort.Value{e.recognitionOutput}, opts)
	if err != nil {
		return nil, fmt.Errorf("initialize SFace: %w", err)
	}
	if err := e.detector.Run(); err != nil {
		return nil, fmt.Errorf("warm YuNet: %w", err)
	}
	if err := e.recognizer.Run(); err != nil {
		return nil, fmt.Errorf("warm SFace: %w", err)
	}
	return e, nil
}

func (e *Engine) Close() {
	if e.detector != nil {
		e.detector.Destroy()
	}
	if e.recognizer != nil {
		e.recognizer.Destroy()
	}
	for _, tensor := range append(e.detectionOutputs, e.detectionInput, e.recognitionInput, e.recognitionOutput) {
		if tensor != nil {
			tensor.Destroy()
		}
	}
	if e.environmentReady {
		ort.DestroyEnvironment()
	}
}

// Embed returns an independent, unit-normalized feature. A live scan can skip a
// busy engine while an enrollment waits for the worker to finish its current frame.
func (e *Engine) Embed(ctx context.Context, encoded []byte, wait bool) ([]float32, error) {
	if len(encoded) == 0 || len(encoded) > FrameLimit {
		return nil, ErrImage
	}
	if wait {
		select {
		case e.gate <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	} else {
		select {
		case e.gate <- struct{}{}:
		default:
			return nil, ErrBusy
		}
	}
	defer func() { <-e.gate }()

	cfg, _, err := image.DecodeConfig(bytes.NewReader(encoded))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 ||
		cfg.Width > 4096 || cfg.Height > 4096 || cfg.Width*cfg.Height > 8_000_000 {
		return nil, ErrImage
	}
	source, _, err := image.Decode(bytes.NewReader(encoded))
	if err != nil {
		return nil, ErrImage
	}
	scale := float64(detectionSize) / float64(max(cfg.Width, cfg.Height))
	width := max(1, int(math.Round(float64(cfg.Width)*scale)))
	height := max(1, int(math.Round(float64(cfg.Height)*scale)))
	if min(width, height) < 64 {
		return nil, ErrQuality
	}
	rect := image.Rect(0, 0, width, height)
	frame := image.NewRGBA(rect)
	draw.BiLinear.Scale(frame, rect, source, source.Bounds(), draw.Src, nil)
	pixels := e.detectionInput.GetData()
	clear(pixels)
	const plane = detectionSize * detectionSize
	for y := range height {
		for x := range width {
			i := y*frame.Stride + x*4
			at := y*detectionSize + x
			pixels[at] = float32(frame.Pix[i+2])
			pixels[at+plane] = float32(frame.Pix[i+1])
			pixels[at+2*plane] = float32(frame.Pix[i])
		}
	}

	if err := e.detector.Run(); err != nil {
		return nil, fmt.Errorf("detect face: %w", err)
	}
	detected := e.detectedFaces(width, height)
	if len(detected) == 0 {
		return nil, ErrNoFace
	}
	if len(detected) > 1 {
		return nil, ErrMultiple
	}
	face := detected[0]
	if min(face.width, face.height) < 60 || face.confidence < 0.83 ||
		face.x+face.width*0.15 < 0 || face.y+face.height*0.15 < 0 ||
		face.x+face.width*0.85 > float64(width) || face.y+face.height*0.85 > float64(height) {
		return nil, ErrQuality
	}

	for i := range face.landmarks {
		face.landmarks[i].x *= float64(cfg.Width) / float64(width)
		face.landmarks[i].y *= float64(cfg.Height) / float64(height)
	}
	if err := align(source, face.landmarks, e.recognitionInput.GetData()); err != nil {
		return nil, err
	}
	if err := e.recognizer.Run(); err != nil {
		return nil, fmt.Errorf("generate face embedding: %w", err)
	}
	vector := append([]float32(nil), e.recognitionOutput.GetData()...)
	norm := math.Sqrt(Cosine(vector, vector))
	if norm <= 0 || math.IsNaN(norm) || math.IsInf(norm, 0) {
		return nil, errors.New("invalid face embedding")
	}
	for i := range vector {
		vector[i] /= float32(norm)
	}
	return vector, nil
}

// Cosine returns the dot product of unit vectors.
func Cosine(left, right []float32) float64 {
	var sum float64
	for i, value := range left {
		sum += float64(value) * float64(right[i])
	}
	return sum
}
