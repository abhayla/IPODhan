# Browser-test sample data

The sample database is a snapshot (`e2e-baseline/seed.dump` in the project folder) with fixed dates.
After restoring and migrating it, move it to the day of the run:

```bash
psql -v ON_ERROR_STOP=1 -d ipodhan_test -f web/tests/e2e/sample-data/refresh-dates.sql
```

The script stops if open, upcoming, closed or listed IPOs are missing for mainboard, NSE SME or BSE SME.
A test must not assume a fixed calendar date is in the past or future of the run unless no run day can change that.
