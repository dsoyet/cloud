import {
  BlobSource,
  EncodedPacketSink,
  Input,
  MP4,
  QTFF,
  WEBM,
  MATROSKA,
} from 'mediabunny';

type Request = { time: number; issued: number; epoch: number };

export class ScanEngine {
  private input: Input;
  private decoder?: VideoDecoder;
  private avcLength = 0;
  private output?: VideoFrame;
  private ready?: Promise<EncodedPacketSink>;
  private pending?: Request;
  private running = false;
  private epoch = 0;
  private last?: number;
  private disposed = false;
  skipped = 0;
  readMs = 0;
  decodeMs = 0;
  latency = 0;
  get depth() {
    return Number(this.running) + Number(!!this.pending);
  }

  constructor(
    file: File,
    private present: (frame: VideoFrame) => void,
    private failed: (reason: unknown) => void,
  ) {
    this.input = new Input({
      source: new BlobSource(file),
      formats: [MP4, QTFF, WEBM, MATROSKA],
    });
  }
  private async init() {
    const track = await this.input.getPrimaryVideoTrack();
    const config = await track?.getDecoderConfig();
    if (!track || !config || typeof VideoDecoder === 'undefined')
      throw Error('无法使用 WebCodecs');
    if (
      config.codec.startsWith('avc') &&
      config.description instanceof Uint8Array
    ) {
      this.avcLength = ((config.description[4] ?? 3) & 3) + 1;
    }
    const cfg: VideoDecoderConfig = {
      ...config,
      hardwareAcceleration: 'prefer-hardware',
      optimizeForLatency: true,
    };
    if (!(await VideoDecoder.isConfigSupported(cfg)).supported)
      cfg.hardwareAcceleration = 'no-preference';
    if (this.disposed) throw Error('已关闭');
    this.decoder = new VideoDecoder({
      output: (frame) => {
        this.output?.close();
        if (this.disposed) frame.close();
        else this.output = frame;
      },
      error: (error) => {
        if (!this.disposed) this.failed(error);
      },
    });
    this.decoder.configure(cfg);
    return new EncodedPacketSink(track);
  }

  request(time: number) {
    if (this.disposed) return;
    if (this.pending) this.skipped++;
    this.pending = { time, issued: performance.now(), epoch: this.epoch };
    if (!this.running) void this.pump();
  }

  private async pump() {
    this.running = true;
    try {
      const sink = await (this.ready ??= this.init());
      // Keep the in-flight frame even if another tick arrived. Only
      // reversal, release or disposal invalidates a generation.
      while (this.pending && !this.disposed) {
        const job: Request = this.pending;
        this.pending = undefined;
        const start = performance.now();
        const opts = { verifyKeyPackets: true };
        const packet =
          (await sink.getKeyPacket(job.time, opts)) ??
          (await sink.getFirstKeyPacket(opts));
        if (!packet) throw Error('没有可独立解码的关键帧');
        if (
          job.epoch !== this.epoch ||
          packet.microsecondTimestamp === this.last
        ) {
          this.skipped++;
          continue;
        }
        const read = performance.now();
        this.readMs = read - start;
        const decoder = this.decoder!;
        try {
          decoder.decode(packet.toEncodedVideoChunk());
        } catch (error) {
          // Chromium 125 can reject AVC with SEI before the access unit
          // delimiter. Only retry that layout, keeping SPS/PPS and IDR intact.
          const data = packet.data;
          const n = this.avcLength;
          if (
            !(error instanceof DOMException) ||
            error.name !== 'DataError' ||
            !n ||
            (data[n]! & 31) !== 6
          )
            throw error;
          let offset = 0;
          while (offset + n < data.length && (data[offset + n]! & 31) === 6) {
            let length = 0;
            for (let i = 0; i < n; i++)
              length = length * 256 + data[offset + i]!;
            offset += n + length;
          }
          if (offset + n >= data.length || (data[offset + n]! & 31) !== 9)
            throw error;
          decoder.decode(
            new EncodedVideoChunk({
              type: 'key',
              timestamp: packet.microsecondTimestamp,
              data: data.subarray(offset),
            }),
          );
        }
        await decoder.flush();
        this.decodeMs = performance.now() - read;
        const frame = this.takeFrame();
        if (!frame) throw Error('解码未返回画面');
        try {
          if (job.epoch !== this.epoch) {
            this.skipped++;
            continue;
          }
          this.present(frame);
          this.last = frame.timestamp;
          this.latency = performance.now() - job.issued;
        } finally {
          frame.close();
        }
      }
    } catch (error) {
      if (!this.disposed) this.failed(error);
    } finally {
      this.running = false;
    }
  }

  private takeFrame() {
    const f = this.output;
    this.output = undefined;
    return f;
  }
  cancel() {
    this.epoch++;
    if (this.pending) this.skipped++;
    this.pending = undefined;
    this.last = undefined;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.takeFrame()?.close();
    this.input.dispose();
  }
}
