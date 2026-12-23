// Local development defaults. scripts/release.cjs supplies the public configuration for uploads.
export const config = {
  appId: 'wx31df967ddb2b7027',
  environment: '',
  templateId: '',
  // Passenger subscription templates by event. `accepted` falls back to templateId.
  templates: { accepted: '', arrived: '', closed: '' },
  driverTemplateId: '',
  // Tells an applicant whether staff approved the application.
  reviewTemplateId: '',
  background: false,
  agreement: '',
  realtimeUrl: '',
  voice: false,
  privacyPolicy: '',
  termsVersion: 'demo',
}
