// Takes a call and never answers, as a decoder stuck on a made-up file would.
globalThis.onmessage = () => {
  for (;;);
};
export {};
