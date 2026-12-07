# gekko のエージェント（作業と会話）のイメージ。CodeBuild（ARM）で作る（infra/agents-stack.ts）。
# 段階 4a の試し（probes/box-identity）の形を写した。CLI を使わず、Box のプロファイルは box/ に直に書いてある。
FROM public.ecr.aws/docker/library/node:24-trixie-slim

RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

# Claude Code。版を固定する。/usr/local に入るので、エージェントは書き換えられない。
ARG CLAUDE_CODE_VERSION=2.1.337
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force && claude --version

RUN userdel -r node && useradd -m -u 1000 bedrock_agentcore

# Box（Linux arm64）。アーカイブの SHA-256 が違えば、ビルドを失敗させる。
COPY box/box-release.env /tmp/box-release.env
RUN . /tmp/box-release.env \
    && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL --retry 3 -o /tmp/box.tar.gz "https://github.com/${BOX_REPO}/releases/download/v${BOX_VERSION}/${BOX_ASSET}" \
    && echo "${BOX_SHA256}  /tmp/box.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/box && tar -xzf /tmp/box.tar.gz -C /opt/box --no-same-owner && rm /tmp/box.tar.gz /tmp/box-release.env \
    && /opt/box/box --version

# 箱の外のランチャーの Python と AgentCore SDK、ワーキングコピーを作る git。/opt と /usr に入るので、箱の中から書き換えられない。
ARG AGENTCORE_SDK_VERSION=1.30.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/launcher \
    && /opt/launcher/bin/pip install --no-cache-dir "bedrock-agentcore==${AGENTCORE_SDK_VERSION}" \
    && /opt/launcher/bin/python -c "import bedrock_agentcore, boto3"
COPY launcher.py /opt/launcher/launcher.py
# エージェントのバージョンの指示。ランチャーが読み、システムプロンプトで渡す（判断 21、事実 6-4）
COPY instructions/ /opt/gekko/instructions/

WORKDIR /app
COPY --chown=bedrock_agentcore:bedrock_agentcore agent.js package.json ./

# Box のプロファイルと規則。Box は、プロファイルがエージェントの持ち物で、エージェントだけが書け、/app の外にあることを求める。
# MCP サーバーのホストは、イメージを作るときに渡す。置き換えた後に、置き換え残しがないかを確かめる。
ARG MCP_HOST
COPY --chown=bedrock_agentcore:bedrock_agentcore box/ /home/bedrock_agentcore/box-profile/
RUN set -eu; \
    test -n "${MCP_HOST}"; \
    echo "${MCP_HOST}" | grep -Eqx '[a-z0-9.-]+'; \
    sed -i "s/__MCP_HOST__/${MCP_HOST}/g" /home/bedrock_agentcore/box-profile/profile.toml; \
    if grep -q '__MCP_HOST__' /home/bedrock_agentcore/box-profile/profile.toml; then exit 1; fi; \
    cp -a /home/bedrock_agentcore/box-profile/resources/. /opt/box/resources/; \
    rm -rf /home/bedrock_agentcore/box-profile/resources /home/bedrock_agentcore/box-profile/box-release.env; \
    chown -R bedrock_agentcore:bedrock_agentcore /home/bedrock_agentcore/box-profile; \
    chmod 0700 /home/bedrock_agentcore/box-profile; \
    find /home/bedrock_agentcore/box-profile -type f -exec chmod 0600 {} +; \
    chown bedrock_agentcore:bedrock_agentcore /app; \
    install -d -o bedrock_agentcore -g bedrock_agentcore -m 0700 /home/bedrock_agentcore/handoff
USER bedrock_agentcore

# 8080: AgentCore Runtime の HTTP の受け口（ランチャー）。Box は 127.0.0.1:8090 で受け、箱の中のエージェント（8081）へ渡す。
EXPOSE 8080
ENTRYPOINT ["/opt/launcher/bin/python", "/opt/launcher/launcher.py"]
