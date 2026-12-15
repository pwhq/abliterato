import { useEffect } from "react";

/**
 * The children of a `data-reveal` block settle in with the page (styles.css). Here, those that start below the first
 * screen are held back until they are scrolled to. Without scripting or with reduced motion nothing is ever hidden.
 */
export function useReveal(): void {
  useEffect(() => {
    if (!("IntersectionObserver" in window) || !matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            (entry.target as HTMLElement).dataset.settle = "in";
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    // A child that holds its own reveal block leaves the entrance to that block's children.
    const waiting = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal] > *")).filter(
      (block) =>
        !block.querySelector(":scope > [data-reveal]") && block.getBoundingClientRect().top >= window.innerHeight,
    );
    for (const block of waiting) {
      block.dataset.settle = "wait";
      observer.observe(block);
    }
    return () => {
      observer.disconnect();
      for (const block of waiting) {
        delete block.dataset.settle;
      }
    };
  }, []);
}
