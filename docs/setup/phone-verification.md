# Phone Verification Setup

BrandBlitz uses Twilio Verify for SMS-based phone verification.

## Environment variables

Set these in `.env` (see `.env.example`):

- `TWILIO_ACCOUNT_SID` - Twilio account SID (`AC...`).
- `TWILIO_AUTH_TOKEN` - Twilio auth token.
- `TWILIO_VERIFY_SERVICE_SID` - Twilio Verify Service SID (`VA...`). **Recommended.**
- `TWILIO_SERVICE_SID` - Legacy alias accepted by the API for the same Verify Service SID.
- `PHONE_HASH_SALT` - Random secret used to hash phone numbers at rest.

Exactly one of `TWILIO_VERIFY_SERVICE_SID` or `TWILIO_SERVICE_SID` must be set when Twilio is configured. The API fails fast during startup if Twilio credentials are present but neither service identifier is set.

## Twilio Verify service

Create a Verify service in Twilio and copy its SID (`VA...`):

- https://www.twilio.com/docs/verify/api/service
- https://console.twilio.com/us1/develop/verify/services

Use that SID as `TWILIO_VERIFY_SERVICE_SID`.

## Local notes

- Phone numbers are normalized to E.164 before verification.
- Phone numbers are stored as HMAC-SHA256 hashes using `PHONE_HASH_SALT`.
- OTP verification is rate-limited/brute-force protected in the API.
