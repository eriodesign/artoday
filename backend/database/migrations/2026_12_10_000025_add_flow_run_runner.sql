-- 运行归属的服务实例（主机名:端口）：启动时只恢复自己中断的运行。
-- 本机的真实后端和测试 / 假引擎后端共用一个数据库，不加这一列会互相接管运行。
ALTER TABLE `ai_flow_runs`
  ADD COLUMN `runner` VARCHAR(64) NOT NULL DEFAULT '' AFTER `user_id`;
