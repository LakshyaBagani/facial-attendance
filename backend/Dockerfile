# Go API with ONNX Runtime and the pinned face models, for linux/amd64 hosts such as Render.
FROM golang:1.26-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=1 go build -trimpath -ldflags="-s -w" -o /out/present ./cmd/present

FROM debian:bookworm-slim AS assets
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /assets
ARG ORT_VERSION=1.31.0
ARG ORT_SHA256=cc5c72baf5ae5c8238a6841f0897227be2d02826b9cf98eaf02fdefaeeb03a57
ARG ZOO=https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models
RUN curl -fsSL --retry 3 -o ort.tgz \
      "https://github.com/microsoft/onnxruntime/releases/download/v${ORT_VERSION}/onnxruntime-linux-x64-${ORT_VERSION}.tgz" \
    && echo "${ORT_SHA256}  ort.tgz" | sha256sum -c - \
    && tar -xzf ort.tgz \
    && cp "onnxruntime-linux-x64-${ORT_VERSION}/lib/libonnxruntime.so.${ORT_VERSION}" libonnxruntime.so \
    && rm -rf ort.tgz "onnxruntime-linux-x64-${ORT_VERSION}"
RUN curl -fsSL --retry 3 -o yunet.onnx "${ZOO}/face_detection_yunet/face_detection_yunet_2026may.onnx" \
    && echo "ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0  yunet.onnx" | sha256sum -c - \
    && curl -fsSL --retry 3 -o sface.onnx "${ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx" \
    && echo "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79  sface.onnx" | sha256sum -c -

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home present
COPY --from=build /out/present /usr/local/bin/present
COPY --from=assets /assets/libonnxruntime.so /opt/present/lib/libonnxruntime.so
COPY --from=assets /assets/yunet.onnx /assets/sface.onnx /opt/present/models/
ENV ORT_LIBRARY=/opt/present/lib/libonnxruntime.so \
    YUNET_MODEL=/opt/present/models/yunet.onnx \
    SFACE_MODEL=/opt/present/models/sface.onnx \
    PORT=10000
USER present
EXPOSE 10000
CMD ["present"]
