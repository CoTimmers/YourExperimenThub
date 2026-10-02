/**
 * Field limits of `POST /auth/register` and `POST /auth/login` (backend
 * `modules/auth/routes.ts`): the inputs never accept more than the server does.
 */
export const AUTH_LIMITS = {
  emailMaxLength: 254,
  passwordMinLength: 8,
  passwordMaxLength: 128,
  /** Researcher handles: 3–30 characters `[a-z0-9_]`. */
  handleMinLength: 3,
  handleMaxLength: 30,
  displayNameMaxLength: 50,
  researcherSignupCodeMaxLength: 200,
} as const
