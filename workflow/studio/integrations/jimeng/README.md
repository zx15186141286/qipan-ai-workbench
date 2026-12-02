# 即梦会员 MCP 源码副本

`membership-tools.cjs` 是 `E:/MCP/即梦MCP/membership-tools.cjs` 的可维护源码副本，由外部 `server.js` 加载。默认官方 CLI 路径相对于部署目录，不能直接把工作台服务脚本指向此文件。

修改后运行 `node --test workflow/studio/test/member-bridge.test.mjs workflow/studio/test/member.test.mjs`。确认没有运行中的即梦任务后，备份外部旧模块，再复制本文件到部署目录；保留 CLI、配置及账号凭据。后端修改需另外重启对应工作台服务。

桥接支持 `t2v`、单图 `first_last_frame` 和视频/图加视频 `m2v`。准备阶段只保存草稿并报价；正式生成仍由用户确认积分后调用 `member_submit_video`。上传和提交均不自动重试。
