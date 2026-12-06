/** Original six-second chip melody, synthesized locally; no remote audio or autoplay. */
export function createPixelAudio(context: AudioContext) {
  const rate = 22050;
  const buffer = context.createBuffer(1, rate * 6, rate);
  const samples = buffer.getChannelData(0);
  const notes = [60,64,67,71,69,67,64,62,60,64,67,72,71,67,64,62];
  for (let i=0; i<samples.length; i++) {
    const t=i/rate, beat=t/.375, step=Math.floor(beat), phase=beat-step;
    const hz=440*2**((notes[step%notes.length]-69)/12);
    const envelope=Math.min(1,phase*30)*Math.max(0,1-phase)**2;
    samples[i]=envelope*(Math.sin(2*Math.PI*hz*t)*.12+Math.sin(6*Math.PI*hz*t)*.025);
  }
  const source=context.createBufferSource();
  source.buffer=buffer;source.loop=true;
  const gain=context.createGain();gain.gain.value=0;
  source.connect(gain);gain.connect(context.destination);source.start();
  return {setVolume:(volume:number)=>gain.gain.setTargetAtTime(volume,context.currentTime,.03),
    dispose:()=>{source.stop();source.disconnect();gain.disconnect();void context.close().catch(()=>{});}};
}
