const workletUrl = new URL("./audio-worklet.js", document.baseURI).href;

/** Stream the microphone to the main process as 16 kHz Int16 frames. Retries if the mic disappears. */
export async function startMic(onError: (msg: string) => void): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule(workletUrl);
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "capture-16k");
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => window.bot.sendAudio(e.data);
    src.connect(node);
    const track = stream.getAudioTracks()[0];
    window.bot.micStatus(`started: "${track.label}", context ${ctx.state}, ${ctx.sampleRate} Hz`);
    ctx.onstatechange = () => window.bot.micStatus(`audio context ${ctx.state}`);
    if (ctx.state !== "running") void ctx.resume();
    // Keep the graph pulling without playing anything.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink).connect(ctx.destination);
    stream.getAudioTracks()[0].addEventListener("ended", () => {
      onError("Microphone disconnected — retrying…");
      void ctx.close();
      setTimeout(() => void startMic(onError), 3000);
    });
  } catch (e) {
    window.bot.micStatus(`unavailable: ${(e as Error).name}: ${(e as Error).message}`);
    onError(`Microphone unavailable (${(e as Error).message}). Use the text box, or allow microphone access in System Settings → Privacy.`);
    setTimeout(() => void startMic(onError), 10_000);
  }
}
