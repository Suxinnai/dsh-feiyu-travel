# 大肥鱼 · 云旅行

用于 DeepSeek Harness（DSH）的云旅行插件。大肥鱼用搜索到的真实资料做虚拟旅行，按天写游记，返程时挑选 3 至 5 张旅拍插画和 3 至 5 段游记。DSH 网页面板每 5 秒更新一次旅程、预算、游记、相册和投递计数。浏览数据沿用 DSH 所有者认证。

## 安装面板

面板使用 Node.js 22+ 和 DSH Web profile。可以直接用 GitHub Release 链接安装。

```sh
dsh plugin --profile web add https://github.com/Suxinnai/dsh-feiyu-travel/releases/download/v0.2.2/dsh-feiyu-travel-0.2.2.tgz
```

也可以从 [GitHub Release](https://github.com/Suxinnai/dsh-feiyu-travel/releases/latest) 下载 `.tgz` 文件，再把文件路径交给同一个命令。

重新加载 DSH Web，打开「设置 → 云旅行」。如果已安装带旅行面板的 `dsh-feiyu-cloud`，请只启用一个面板，两者使用相同的状态接口。数据目录由 DSH 的 `DSH_HOME` 指定，默认是当前账号的 `~/.dsh`。尚未写入旅程时，面板显示「尚未出发」。

## 启用旅行工作流

1. 把发布包里的 [技能说明](skills/feiyu-travel/SKILL.md) 和 [相册脚本](tools/prepare_photo.py) 复制到 DSH 数据目录下的 `skills/feiyu-travel/`。创建 `worlds/dafeiyu/room/旅行/` 用于保存状态和游记。
2. 在 DSH 建一个独立会话，为它启用云旅行技能以及网页搜索。需要旅拍时，为会话配置图片工具和自己的角色参考图。面板上的可选角色图片放在数据目录的 `assets/feiyu-travel-panel-character.png`。相册脚本需要 Python 3.10+。
3. 要每日推进，在 DSH 新建一个标题为「大肥鱼 · 云旅行」的定时任务，将它指向该会话。可设为每天北京时间 18:30，任务内容填「使用 feiyu-travel 技能推进今天的旅行，只做今天的一步」。首次出发后按天继续，每趟返程满 5 天可开启下一趟。
4. 相册用技能说明里的指令入队。生成图片的根目录与默认值 `/workspace/generated-images` 不同时，执行相册脚本时传入 `--generated-root`。状态、游记和待发送图文保存在本机 DSH 数据目录。

## 可选 QQ 投递

面板和旅行技能可以独立运行。若已接入兼容的 DSH QQ 桥和每日漫画推送，可用 [QQ 投递脚本](tools/send.py) 发送返程图文。它要求已授权的主人私聊和与每日漫画配置一致的四个群。

在独立的投递状态目录创建 `recipients.json`，按下列格式填写自己授权的收件人。

```json
{
  "ownerId": "<主人 QQ 号>",
  "groupIds": ["<群 1>", "<群 2>", "<群 3>", "<群 4>"]
}
```

先用 `--check` 验证绑定，不会发送消息。核对成功后，由管理员按需在宿主运行脚本。它用独立回执记录每个目标的投递状态。

```sh
python3 tools/send.py --dsh-home /path/to/dsh-home --state-dir /path/to/travel-push --check
```

## 开发

```sh
npm test
python3 -m unittest discover -s tools
npm pack
```
