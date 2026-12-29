import { useRef, useState, type ReactNode } from "react";

type AwardCard = { id: string; title: string; content: ReactNode };

export function CyberAwardDeck({ cards }: { cards: AwardCard[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const active = Math.max(0, cards.findIndex(card => card.id === selectedId));

  function select(index: number) {
    if (!cards[index] || index === active) return;
    if (stage.current?.contains(document.activeElement)) stage.current.focus({ preventScroll: true });
    setSelectedId(cards[index].id);
  }

  return <>
    <div className="cyber-award-stage" ref={stage} role="group" aria-label="横向浏览荣誉奖项" tabIndex={0}
      onKeyDown={event => {
        if (event.defaultPrevented || (event.target as Element).closest("dialog")) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        select(active + (event.key === "ArrowRight" ? 1 : -1));
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("dialog")) return;
        suppressClick.current = false;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        // Capture on the original target so a tap can still open its link, image or disclosure.
        (event.target as Element).setPointerCapture(event.pointerId);
      }}
      onDragStart={event => { if (drag.current) event.preventDefault(); }}
      onPointerCancel={() => { drag.current = null; }}
      onPointerUp={event => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        drag.current = null;
        const dx = event.clientX - start.x;
        if (Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(event.clientY - start.y)) return;
        suppressClick.current = true;
        select(active + (dx < 0 ? 1 : -1));
      }}
      onClickCapture={event => {
        if (suppressClick.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      {cards.map(({ id, title, content }, index) => {
        const offset = index - active;
        return <div key={id} className="cyber-award-slide" data-offset={offset} hidden={Math.abs(offset) > 1}>
          <div className="cyber-award-face" inert={offset !== 0} aria-hidden={offset !== 0 || undefined}>{content}</div>
          {Math.abs(offset) === 1 && <button type="button" className="cyber-award-select" tabIndex={-1}
            aria-label={`切换至${title || `奖项 ${index + 1}`}`} onClick={() => select(index)} />}
        </div>;
      })}
    </div>
    <div className="cyber-award-controls">
      <button type="button" disabled={active === 0} onClick={() => select(active - 1)}>上一奖项</button>
      <output aria-label="奖项页码" aria-live="polite" aria-atomic="true">{active + 1} / {cards.length}</output>
      <button type="button" disabled={active === cards.length - 1} onClick={() => select(active + 1)}>下一奖项</button>
    </div>
  </>;
}
