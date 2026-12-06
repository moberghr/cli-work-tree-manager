/** A stand-in for the browser's SpeechRecognition, driven by the test (dictation-engine and dictation-box tests). */
export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  processLocally?: boolean;
  onstart: (() => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  starts = 0;
  aborted = false;
  /** The phrases so far this session: [text, final]. */
  private results: Array<[string, boolean]> = [];

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.starts++;
    this.results = [];
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.aborted = true;
  }

  /**
   * It hears `text` (interim), then decides on it (`final`). A final phrase always comes after an interim one for it, as
   * real recognizers send them: one not heard as interim yet is, first.
   */
  hear(text: string, final: boolean) {
    const pending = this.results[this.results.length - 1];
    if (final && !(pending && !pending[1])) this.hear(text, false);
    this.emit(text, final);
  }
  private emit(text: string, final: boolean) {
    const last = this.results[this.results.length - 1];
    const index = last && !last[1] ? this.results.length - 1 : this.results.length;
    this.results[index] = [text, final];
    const results = this.results.map(([t, f]) => Object.assign([{ transcript: t }], { isFinal: f }));
    this.onresult?.({ resultIndex: index, results });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }

  static reset() {
    FakeRecognition.instances = [];
    FakeRecognition.available = undefined;
  }
  static get last(): FakeRecognition {
    return FakeRecognition.instances[FakeRecognition.instances.length - 1];
  }
}
