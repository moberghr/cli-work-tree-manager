// A stand-in agent for scripts/terminal-bench: raw-mode, echoes each key at once (so an echo's time is the
// terminal's, not the agent's), and on a control key prints like a busy agent does.
//
//   Ctrl+A  flood: BENCH_FLOOD_LINES coloured lines (default 200 000), as fast as the PTY takes them
//   Ctrl+E  fill: 3 000 coloured lines (a scrollback to scroll through)
//   Ctrl+B  stream: BENCH_STREAM_MS (default 5 000) of an inline TUI repainting its 8-line status area in
//           synchronized frames every 16 ms, a transcript line every 4th frame
//   Ctrl+G  the same every 100 ms, as an agent that shows a spinner while it thinks
//
// Each ends with BENCH-DONE in a write of its own, 50 ms after its last output.
const out = process.stdout;
const FLOOD_LINES = Number(process.env.BENCH_FLOOD_LINES || 200000);
const STREAM_MS = Number(process.env.BENCH_STREAM_MS || 5000);
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

if (process.stdin.isTTY) process.stdin.setRawMode(true);
out.write(`BENCH-AI READY pid=${process.pid}\r\n> `);

let busy = false;
const done = () =>
  setTimeout(() => {
    out.write('\r\nBENCH-DONE\r\n> ');
    busy = false;
  }, 50);

const line = (i) =>
  `\x1b[3${1 + (i % 6)}m${String(i).padStart(7, ' ')}\x1b[0m \x1b[2msrc/core/pty/\x1b[0m\x1b[1mfile-${i % 97}.ts\x1b[0m:${i % 400} the quick brown fox jumps over\r\n`;

function print(lines) {
  busy = true;
  let i = 0;
  const go = () => {
    while (i < lines) {
      let chunk = '';
      for (let n = 0; n < 200 && i < lines; n++) chunk += line(i++);
      if (!out.write(chunk)) return void out.once('drain', go);
    }
    done();
  };
  go();
}

function stream(everyMs) {
  busy = true;
  const started = Date.now();
  let frame = 0;
  // The transcript's last line and the 7-line status area, above the input line the cursor stays on.
  out.write('\r\n'.repeat(8) + '> ');
  const tick = setInterval(() => {
    const elapsed = Date.now() - started;
    if (elapsed >= STREAM_MS) {
      clearInterval(tick);
      return done();
    }
    // A transcript line every 4th frame: the screen scrolls by one, and the line is written above the area.
    let s = '\x1b[?2026h' + (frame % 4 === 0 ? '\r\n> ' : '') + '\x1b7\x1b[8A\r';
    if (frame % 4 === 0)
      s += `\x1b[2K\x1b[36m●\x1b[0m streamed line ${frame / 4}: lorem ipsum dolor sit amet, consectetur adipiscing elit\r\n`;
    else s += '\x1b[1B';
    s += `\x1b[2K\x1b[33m${SPIN[frame % SPIN.length]}\x1b[0m Working… \x1b[2m(${(elapsed / 1000).toFixed(1)}s · ↓ ${frame * 37} tokens · esc to interrupt)\x1b[0m\r\n`;
    s += '\x1b[2K\x1b[2m╭──────────────────────────────────────────────────────────────────────╮\x1b[0m\r\n';
    for (let r = 0; r < 4; r++)
      s += `\x1b[2K\x1b[2m│\x1b[0m \x1b[3${1 + ((frame + r) % 6)}m${'▇'.repeat(1 + ((frame + r * 7) % 60))}\x1b[0m\x1b[72G\x1b[2m│\x1b[0m\r\n`;
    s += '\x1b[2K\x1b[2m╰──────────────────────────────────────────────────────────────────────╯\x1b[0m\r\n';
    s += '\x1b8\x1b[?2026l';
    out.write(s);
    frame++;
  }, everyMs);
}

process.stdin.on('data', (d) => {
  for (const b of d) {
    if (b === 0x03) process.exit(0);
    if (!busy && b === 0x01) print(FLOOD_LINES);
    else if (!busy && b === 0x05) print(3000);
    else if (!busy && b === 0x02) stream(16);
    else if (!busy && b === 0x07) stream(100);
    else if (b === 0x0d) out.write('\r\n> ');
    else if (b >= 0x20) out.write(Buffer.from([b])); // a byte at a time: the terminal puts a UTF-8 character together
  }
});
setInterval(() => {}, 1 << 30);
