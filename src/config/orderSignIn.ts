// Guest checkout is the default (no Google account required — Facebook / Instagram in-app browsers cannot sign in with
// Google). Google sign-in at "confirm order" only with VITE_ORDER_SIGN_IN=google (then the Worker should also run
// ORDER_SIGN_IN=google). One source for Checkout and the prize wheel, so their wording always matches the mode.
export const ORDER_SIGN_IN_GOOGLE = String(import.meta.env.VITE_ORDER_SIGN_IN || 'optional') === 'google';
