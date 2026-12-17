import { ref } from '@kikiutils/mongoose/schema-builders';

export const admin = () => ref('Admin');
export const adminRole = () => ref('AdminRole');
export const emailProvider = () => ref('EmailProvider');
export const file = () => ref('File');
export const smsProvider = () => ref('SmsProvider');

// Refs above are reserved for upstream shared base models.
// Downstream projects must add project-specific refs below this comment.
