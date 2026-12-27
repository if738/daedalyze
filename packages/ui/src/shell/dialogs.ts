/**
 * Whether a dialog is over the screen, whichever it is. Keys of the screen and of the whole app stay
 * out of the way then: behind a dialog they would move something the user does not see.
 */
export const dialogOpen = (): boolean =>
  document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu']") !== null;
