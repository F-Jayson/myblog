export const USER_PASSWORD_MIN_LENGTH = 8;

export function registrationNeedsCaptcha(emailRegistrationEnabled: boolean): boolean {
	return !emailRegistrationEnabled;
}
