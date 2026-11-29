"use client";

import { useEffect } from "react";
import AOS from "aos";

export default function ScrollEffects() {
  useEffect(() => {
    const targets = document.querySelectorAll<HTMLElement>(
      ".hero-copy, .hero-visual, .trust-strip > div, .story-label, .story-main, .story-aside, .how-head, .how-step, .feature-heading, .feature-row, .privacy-lead, .privacy-row, .permission-note, .ai-art, .ai-copy, .pricing-heading, .price-col, .faq-heading, .faq-item, .closing, .site-footer",
    );
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    targets.forEach((target, index) => {
      target.dataset.aos = "fade-up";
      target.dataset.aosDelay = `${Math.min(index % 4, 3) * 70}`;
    });

    AOS.init({ duration: 650, easing: "ease-out-cubic", once: true, offset: 36, disable: reducedMotion });
    return () => AOS.refreshHard();
  }, []);

  return null;
}
