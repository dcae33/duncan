/** A header's name as services compare it: capitals do not count, and many take a low line for a hyphen. */
export const foldedHeader = (name: string): string => name.toLowerCase().replaceAll("_", "-");
