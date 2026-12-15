// AudioWorklet: continuous mono PCM16 chunks (20 ms) for live microphone streaming.
class OpendiveMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(Math.max(1, Math.round(sampleRate / 50)));
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, input[i]));
      this.chunk[this.offset++] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      if (this.offset >= this.chunk.length) {
        const out = this.chunk.buffer;
        this.port.postMessage(out, [out]);
        this.chunk = new Int16Array(Math.max(1, Math.round(sampleRate / 50)));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("opendive-mic", OpendiveMicProcessor);
