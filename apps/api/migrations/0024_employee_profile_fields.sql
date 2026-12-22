-- Add optional employee profile fields (DOJ, email, emergency contact, profile photo)
ALTER TABLE employees ADD COLUMN date_of_joining TEXT;
ALTER TABLE employees ADD COLUMN email TEXT;
ALTER TABLE employees ADD COLUMN emergency_contact TEXT;
ALTER TABLE employees ADD COLUMN profile_photo_r2_key TEXT;
