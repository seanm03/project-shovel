export function focusElement(id: string): boolean {
  const element = document.getElementById(id);
  if (element instanceof HTMLElement) {
    element.focus();
    return document.activeElement === element;
  }
  return false;
}

export function focusFirstResultHeading(prefix: string): boolean {
  const heading = document.querySelector<HTMLElement>(`[id^="${prefix}"]`);
  if (heading) {
    heading.focus();
    return document.activeElement === heading;
  }
  return false;
}

export function announce(
  message: string,
  region: HTMLElement | null = document.querySelector<HTMLElement>('.status-region'),
): boolean {
  if (!region) {
    return false;
  }
  region.textContent = message;
  return true;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
