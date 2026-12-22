-- Add skipped_invalid_address status for payout rows where the winner address is not a valid Stellar public key.

ALTER TABLE payouts DROP CONSTRAINT IF EXISTS payouts_status_check;
ALTER TABLE payouts DROP CONSTRAINT IF EXISTS payouts_amount_positive;
ALTER TABLE payouts DROP CONSTRAINT IF EXISTS payouts_failed_requires_message;

ALTER TABLE payouts
  ADD CONSTRAINT payouts_status_check
  CHECK (status IN (
    'pending',
    'processing',
    'completed',
    'fee_bump_pending',
    'fee_bump_failed',
    'failed',
    'sent',
    'confirmed',
    'skipped_dust',
    'skipped_invalid_address'
  ));

ALTER TABLE payouts
  ADD CONSTRAINT payouts_amount_positive
  CHECK (amount_stroops > 0 OR status IN ('skipped_dust', 'skipped_invalid_address'));

ALTER TABLE payouts
  ADD CONSTRAINT payouts_failed_requires_message
  CHECK (
    ((status = 'failed') = (LENGTH(error_message) > 0))
    OR (status = 'skipped_dust' AND error_message = 'amount below MIN_TRANSFERABLE')
    OR (status = 'skipped_invalid_address' AND error_message = 'invalid stellar address')
  );
