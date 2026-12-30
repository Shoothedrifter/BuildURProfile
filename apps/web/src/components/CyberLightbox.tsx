import { portfolioLinkedText } from "./portfolioLinkedText";
import { useLayoutEffect, useRef } from "react";

type Props = {
  src: string;
  caption: string;
  onClose: () => void;
  gallery?: { index: number; count: number; select: (index: number) => void };
};

export function CyberLightbox({ src, caption, onClose, gallery }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const trigger = document.activeElement as HTMLElement | null;
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    if (typeof dialog?.showModal === "function") dialog.showModal();
    else dialog?.setAttribute("open", "");
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (dialog?.open) {
        if (typeof dialog.close === "function") dialog.close();
        else dialog.removeAttribute("open");
      }
      trigger?.focus?.({ preventScroll: true });
    };
  }, []);

  function navigate(step: number) {
    if (gallery) gallery.select((gallery.index + gallery.count + step) % gallery.count);
  }

  return <dialog ref={dialogRef} className="cyber-lightbox" aria-modal="true" aria-label={caption || "图片预览"}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (gallery && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        navigate(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <button ref={closeRef} type="button" className="cyber-lightbox-close" aria-label="关闭图片预览" onClick={onClose}>关闭 ✕</button>
    <figure className="cyber-lightbox-figure"><img src={src} alt={caption} />{caption && <figcaption>{portfolioLinkedText(caption)}</figcaption>}</figure>
    {gallery && <div className="cyber-lightbox-pager">
      <button type="button" onClick={() => navigate(-1)}>上一张</button>
      <span aria-live="polite" aria-atomic="true">{gallery.index + 1} / {gallery.count}</span>
      <button type="button" onClick={() => navigate(1)}>下一张</button>
    </div>}
  </dialog>;
}
