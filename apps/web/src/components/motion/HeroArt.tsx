/**
 * The home page's hero drawing (D-067): three towers in an arch, in line with the brand mark.
 * It fills the hero's second column while the hero has no picture, and draws itself once when
 * the page opens (app/(site)/motion.css).
 *
 * COMPLIANCE / honesty: it is an abstract ornament, hidden from assistive technology. It shows
 * no project and must never be made to look like one: a project's picture comes from the CMS
 * with its honest label, and only once the project has its UP-RERA registration (D-002, D-060).
 */
const TOWERS = [
  "M30 410H370",
  "M80 410V200H158V410M80 242H158M80 284H158M80 326H158M80 368H158",
  "M172 410V130H248V410M210 130V92M172 172H248M172 214H248M172 256H248M172 298H248M172 340H248M172 382H248",
  "M262 410V236H336V410M262 278H336M262 320H336M262 362H336",
  "M196 410V384a14 14 0 0 1 28 0V410M318 110l4 14 14 4-14 4-4 14-4-14-14-4 14-4z",
];

export function HeroArt() {
  return (
    <div className="mo-arch" aria-hidden="true" data-testid="hero-art">
      <span className="mo-arch-shadow" />
      <span className="mo-arch-frame">
        <svg
          viewBox="0 0 400 500"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          focusable="false"
        >
          {TOWERS.map((d, i) => (
            // pathLength 1: the drawing-in animation counts each path's stroke as 1 (motion.css).
            <path key={i} d={d} pathLength={1} className={`mo-i-${i}`} />
          ))}
        </svg>
      </span>
    </div>
  );
}

export default HeroArt;
