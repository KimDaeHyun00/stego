/**
 * What an agent reads before it makes a film: how the page works, and to look, fix and look again,
 * after T3 Code's launch-video skill (MIT). Rules about story, look and motion are missing on
 * purpose. Blind judges gave films made with two sets of them 80 and 77 points of 100, and films
 * made with this text alone 85 and 86. Compare real films again before you add any.
 */
export const VIDEO_GUIDE = `# The page
- One .html file whose body is exactly as large as the film, overflow hidden. Pictures and fonts lie beside it and load by relative path (only with path; inline html needs data: URIs); public URLs such as Google Fonts load too.
- window.seek = (t) => { ... } draws the page as it is at second t, from t alone. It may be async. No timers, no requestAnimationFrame, nothing remembered from the call before: the camera jumps around in time and three pages draw at once. CSS animations work too; they all start at second 0, so use animation-delay. GSAP: a paused timeline and window.seek = (t) => { tl.seek(t); }.
- Two helpers are enough for most of it: const at = (a, b, t) => Math.min(1, Math.max(0, (t - a) / (b - a))), and an ease such as const land = (p) => 1 - (1 - p) ** 4.
- Move with transform and opacity. Big blurs, filters and WebGL make every picture slow. A full-size gradient on a dark ground shows bands: break it with texture or light.

# The rounds
1. Call with preview: true. You get a sheet of pictures across the film and a list of text that overlaps, is cut off, is too small or leaves too early. Text inside aria-hidden="true" is scenery and is left out. Words drawn on a canvas are not seen, so check those yourself.
2. Look at the sheet as a stranger who scrolls past: would you stop at 0.0 s? What is that thing, in each picture? What makes this film different from any other on its subject? Anything that floats, clips, collides or stands empty? Fix the worst first. from and to show one fast move closely.
3. After two or three rounds call without preview for the mp4. It is silent; say so if the user expects music or a voice.`;
