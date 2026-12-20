-- Keep the generation CDN URL because video models require HTTP(S) references for private talent images.
ALTER TABLE `ai_talent_assets`
  ADD COLUMN `remote_url` VARCHAR(1024) NULL AFTER `url`;
