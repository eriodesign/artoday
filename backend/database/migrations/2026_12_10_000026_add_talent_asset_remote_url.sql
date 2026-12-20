-- 模特素材的引擎公网链接（生成时引擎返回的 CDN 地址）：视频模型的参考图只接受 http(s) 链接，本地私有文件内联不了。
ALTER TABLE `ai_talent_assets`
  ADD COLUMN `remote_url` VARCHAR(1024) NULL AFTER `url`;
