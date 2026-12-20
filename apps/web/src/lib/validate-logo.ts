/** #1809: client-side brand kit upload validation. */
export const MAX_LOGO_BYTES = 5 * 1024 * 1024;
export const MIN_LOGO_DIMENSION = 400;

export function validateLogo(file: { size: number; type: string; width: number; height: number }): string | null {
  if (file.size > MAX_LOGO_BYTES) return "File must be 5MB or smaller";
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) return "Only image files are accepted";
  if (file.width < MIN_LOGO_DIMENSION || file.height < MIN_LOGO_DIMENSION) {
    return `Logo must be at least ${MIN_LOGO_DIMENSION}x${MIN_LOGO_DIMENSION}`;
  }
  return null;
}
