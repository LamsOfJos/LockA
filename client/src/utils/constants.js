// App data is kept in a local prototype store until the production API is connected.
export const ZERO_HASH = '0'.repeat(64);

export const PassportStatus = { 0: 'Active', 1: 'Suspended', 2: 'Revoked' };
export const ProviderStatus = { 0: 'Pending', 1: 'Verified', 2: 'Suspended', 3: 'Revoked' };
export const RecordStatus = { 0: 'Active', 1: 'Amended', 2: 'Revoked' };
export const AccessStatus = { 0: 'Pending', 1: 'Approved', 2: 'Rejected', 3: 'Revoked', 4: 'Expired' };

export const ProviderTypes = [
  { value: 0, label: 'Hospital' },
  { value: 1, label: 'Clinic' },
  { value: 2, label: 'Doctor' },
  { value: 3, label: 'Laboratory' },
  { value: 4, label: 'Pharmacy' },
  { value: 5, label: 'Insurance Company' },
  { value: 6, label: 'Public Health Agency' },
];

export const RecordTypes = [
  { value: 0, label: 'Lab Result' },
  { value: 1, label: 'Prescription' },
  { value: 2, label: 'Diagnosis' },
  { value: 3, label: 'Vaccination' },
  { value: 4, label: 'Surgery Report' },
  { value: 5, label: 'Allergy Record' },
  { value: 6, label: 'Insurance Record' },
  { value: 7, label: 'Medical Summary' },
];

export const RecordScopes = [
  { value: 0, label: 'All Records' },
  { value: 1, label: 'Lab Results Only' },
  { value: 2, label: 'Prescriptions Only' },
  { value: 3, label: 'Vaccination Records Only' },
  { value: 4, label: 'Emergency Summary Only' },
  { value: 5, label: 'Insurance Data Only' },
];
