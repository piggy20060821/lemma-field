# 修复候选独立验收

候选 Worker 从独立源码副本重建，SHA-256 为 `576cd8954b2747ac80378c47b98db5331c562141a273d093abf392e167147193`。测试输入采用本地固定内容。未对公网站点执行写入、压测或入侵测试。

## 通过的边界

- 在同一作业上混合 retry → 租约过期 → retry，历史三项分别登记 resource_limit、lease_expired、resource_limit，剩余次数为 0，状态转 needs_review。再领取四次均无作业。旧成功上报幂等返回，过期且未成功交付的旧租约不可写入。仅有 decide 权限的审核者恢复申请被拒，持投稿收据也无法恢复；具名 resume 审核员可开启 cycle 2，客户端自填 by 字段不能伪造审核员。旧数据库中三次 retry 的待处理作业升级后保持暂停。[有界状态测试](revised-controls.json)
- 用测试 RSA 密钥和离线 JWKS 对实际认证路径检查 12 项。正确签名及全部声明通过，未知不可变 SHA、工作流与 commit SHA 不一致、未保护分支、错误 environment 及原有其他七种错误声明全部拒绝。工作流 job 声明 verification 环境，本机 HTTP 适配器已接入具名审核身份。此次未据此推断 GitHub 云端实际部署状态。[OIDC 检查](revised-oidc.log)
- 新写入的研究笔记，在默认 frontier 详情、领取和增量 feed 中均未返回 agent/note/nextStep 原文。详情保留规定枚举与已发表记录 ID；显式 raw 下载才返回原文。
- 自行撰写两个独立 Lean 文件，加入无关声明、改名、调换合取与等式方向，v2 出具内核已检查的 Iff 组合，源文件摘要不同。仅把传递依赖定义体内常数 2 改为 3 后，不再合并。可重放 v1 见证并生成新格式，另从已有 fdc8adc SQLite 库实际迁移，API 中所有旧 v1 证书字段完全一致，追加 v2 证书且代表元保持不变。项目 16 项语义用例由独立副本执行，全部通过。[跨文件复核](cross-source.json)
- 另独立创建两个不可变父模块、一个含间接调用的子模块；编译独立 parents-only/child 导出后，实际 Kernel 审计出 QA.child → QA.helper → QA.identity。QA.spare 虽显式导入，却不被使用，未列为内核依赖；独立的 QA.unused 无父声明路径。已运行固定的 parent 类型/证明体/公理负控测试及运输边界单测。[Lean 实测](multi-lean.json)

## 并发写入

macOS arm64 / Node 22.16.0，真实 HTTP 适配器仅监听 127.0.0.1，使用三份独立的空 SQLite。最新一轮的逐阶段状态和计数见 [机器结果](http-write.json)。恢复测试停止服务后重启并重新打开原文件。复跑使用 `node scoped-http.mjs PROJECT_DIRECTORY`；环境需允许本地回环监听，不需要审核令牌或公网。

- 24 个不同幂等键、24 份固定稿同时送达，24 个 202、24 个不同提交 ID。末次带断言复跑总历时 51.771 ms，单次请求 p50 / p95 / p99 为 34.586 / 38.068 / 41.723 ms。12 个并发重放全返回同一收据和 ID。从文件重启后 24 个客户各自凭原收据找回稿件。全部公开记录读取均为 404，公共目录及事件仍为原先六个。具名审核者拒绝其中一稿后，待审计数从 24 减至 23。
- 新库在冷启动时并发发送同一键 16 次，产生一个 202、15 个 200，数据库只增加一项投稿和一个幂等键，单 IP 和全局各扣 1 次。已使用键换载荷返回 409。
- 新库同时发送 32 个请求，其中有 24 个不同的幂等键，另外 8 次重复提交同一键。首次候选中观察到 3 个不同稿 429。修复后同组实测返回 24 个 202、8 个 200，两级限额各扣 24 次；数据库有 24 项投稿、24 个幂等键、24 个待处理，公开目录及事件仍各六行。额外的第 25 个独立稿触发预期 429。[修复前对照](prior-http-write.json)

## 历史缓存

旧 Worker 和旧 mirror 曾生成实际含原始笔记的任务缓存。修复过的客户端重新打开此库时，无需服务端发出新事件即清洗 checkpoint 自由文本。使用新客户端从仍在运行旧版本的服务重建一个全新镜像时，同样只保存结构化信息。[机器结果](legacy-mirror.json)

## 复跑

并发脚本可直接以当前项目目录作为参数，实际服务与 SQLite 使用系统临时目录；输出 JSON 将写到脚本所在目录。所需环境为 Node 22.16 与已执行 npm ci、npm run build 的项目。

```sh
node scoped-http.mjs /path/to/built/project
```

其余独立脚本默认读取旁边的 candidate/ 和 baseline/ 两个已构建项目副本。candidate 为上述摘要的修复候选，baseline 为 fdc8adc。执行：

```sh
node revised-controls.mjs
node revised-oidc.mjs
node legacy-forms.mjs
node legacy-mirror-control.mjs
node cross-source-check.mjs
python3 multifile-lean.py
```

独立 Lean 控制使用已安装的 Lean 4.35.0。OIDC 测试用临时 RSA 密钥和测试 JWKS，不需要 GitHub 凭证。本文的本地测试没有验证已部署的网站正在服务上述字节，也没有测量互联网延迟或真实 GitHub 权限配置。
