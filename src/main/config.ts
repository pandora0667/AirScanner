// Build-level configuration.

/**
 * Where "Send feedback" addresses its mail draft. Leave empty to hide the feature until
 * a support mailbox exists.
 */
export const SUPPORT_EMAIL = 'contact@nangman.cloud'

/**
 * The web address of the published privacy policy (the text is PRIVACY.md). The App
 * Store requires the link inside the app. Empty hides the link.
 */
export const PRIVACY_POLICY_URL = 'https://github.com/pandora0667/AirScanner/blob/main/PRIVACY.md'

/** Largest picture of a survey accepted for saving as an image or a PDF. */
export const MAX_SURVEY_PICTURE_BYTES = 32 * 1024 * 1024

/** Largest floor plan image accepted for a survey. */
export const MAX_FLOOR_PLAN_BYTES = 8 * 1024 * 1024
