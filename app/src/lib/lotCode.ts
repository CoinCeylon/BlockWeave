/** The short code a person reads to tell lots apart: the first 8 characters of the lot token, upper case (same as the passport page). */
export const lotCode = (lotName: string): string => lotName.slice(0, 8).toUpperCase();
