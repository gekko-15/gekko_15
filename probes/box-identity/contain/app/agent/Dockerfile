# Node 24 の公式イメージ（Debian trixie）。node は /usr/local/bin にある。
FROM public.ecr.aws/docker/library/node:24-trixie-slim

RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

# Claude Code。版を固定する。/usr/local に入るので、エージェントは書き換えられない。
ARG CLAUDE_CODE_VERSION=2.1.337
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force && claude --version

WORKDIR /app

RUN userdel -r node && useradd -m -u 1000 bedrock_agentcore

# box, its two helpers and its packs, from the public box release (Linux arm64). The CLI names the
# release in box-release.env, from box.version in agentcore.json, which this runtime needs to run in
# a box, with the archive's SHA-256, so a changed asset fails the build. `agentcore dev` stages the folder
# as .box-dev/ and names it with BOX_DIST, so it never overwrites what build and deploy staged.
# When the Runtime profile reads a key from AWS Secrets Manager, box-release.env also names the AWS
# CLI and its SHA-256: box runs `aws` outside its sandbox to read the key, so a changed archive fails
# the build, and the CLI goes in /usr/local, which the agent cannot write.
# Before the app is copied, so a code change does not download box again.
ARG BOX_DIST=.box-dist
COPY ${BOX_DIST}/box-release.env /tmp/box-release.env
RUN . /tmp/box-release.env \
    && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
       ${AWS_CLI_URL:+unzip} \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL --retry 3 -o /tmp/box.tar.gz "https://github.com/${BOX_REPO}/releases/download/v${BOX_VERSION}/${BOX_ASSET}" \
    && echo "${BOX_SHA256}  /tmp/box.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/box && tar -xzf /tmp/box.tar.gz -C /opt/box --no-same-owner && rm /tmp/box.tar.gz \
    && if [ -n "${AWS_CLI_URL:-}" ]; then \
         curl -fsSL -o /tmp/awscli.zip "${AWS_CLI_URL}" \
         && echo "${AWS_CLI_SHA256}  /tmp/awscli.zip" | sha256sum -c - \
         && unzip -q /tmp/awscli.zip -d /tmp/awscli \
         && /tmp/awscli/aws/install --install-dir /usr/local/aws-cli --bin-dir /usr/local/bin \
         && rm -rf /tmp/awscli /tmp/awscli.zip \
         && /usr/local/bin/aws --version; \
       fi \
    && rm /tmp/box-release.env

# 箱の外で動くランチャー（launcher.py）の Python と、AgentCore SDK。ワーキングコピーを作る git も入れる。
# どれも /opt と /usr に入るので、箱の中のエージェントは書き換えられない。
ARG AGENTCORE_SDK_VERSION=1.30.0
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv git \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/launcher \
    && /opt/launcher/bin/pip install --no-cache-dir "bedrock-agentcore==${AGENTCORE_SDK_VERSION}" \
    && /opt/launcher/bin/python -c "import bedrock_agentcore, boto3"
COPY launcher.py /opt/launcher/launcher.py

COPY --chown=bedrock_agentcore:bedrock_agentcore package.json agent.js ./

# The box profile, its policy files, and the generated @box/agentcore pack, which build and deploy
# stage in the box dist folder; dev stages the runtime's .box/<runtime>/local/profile.toml there.
# The profile reads the gateway URL and the deployed resources from the environment through the
# pack and signs with a bare `aws://`, so the image runs `box run` directly, with no start script.
# box requires the profile be owned by the agent and writable only by it, and outside /app; the
# generated pack joins box's own packs beside the binary.
COPY --chown=bedrock_agentcore:bedrock_agentcore ${BOX_DIST}/ /home/bedrock_agentcore/box-profile/
# CLI は配備用のプロファイルの受け口を 0.0.0.0:8080 に書く。8080 は箱の外のランチャーが受けるので、
# box の受け口を 127.0.0.1:8090 に移す。書き替えた後の行を確かめ、違えばビルドを失敗させる。
RUN set -eu; \
    if [ -d /home/bedrock_agentcore/box-profile/resources ]; then \
      cp -a /home/bedrock_agentcore/box-profile/resources/. /opt/box/resources/; \
      rm -rf /home/bedrock_agentcore/box-profile/resources; \
    fi; \
    rm -f /home/bedrock_agentcore/box-profile/box-release.env; \
    sed -i 's/^listen = "0\.0\.0\.0:8080"$/listen = "127.0.0.1:8090"/' /home/bedrock_agentcore/box-profile/profile.toml; \
    grep -qx 'listen = "127.0.0.1:8090"' /home/bedrock_agentcore/box-profile/profile.toml; \
    if grep -q '0\.0\.0\.0:8080' /home/bedrock_agentcore/box-profile/profile.toml; then exit 1; fi; \
    chmod 0700 /home/bedrock_agentcore/box-profile; \
    find /home/bedrock_agentcore/box-profile -type f -exec chmod 0600 {} +; \
    rm -rf /app/.box-dist /app/.box-dev; \
    /opt/box/box --version; \
    chown bedrock_agentcore:bedrock_agentcore /app; \
    install -d -o bedrock_agentcore -g bedrock_agentcore -m 0700 /home/bedrock_agentcore/handoff
USER bedrock_agentcore

# AgentCore Runtime service contract ports
# https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-service-contract.html
# 8080: HTTP Mode
# 8000: MCP Mode
# 9000: A2A Mode
EXPOSE 8080 8000 9000

# ランチャーが 8080 で呼び出しを受け、box を子として起こす。box は 127.0.0.1:8090 で受け、
# 箱の中のエージェント（8081）へ渡す。身元つきの資格情報と JWT-SVID は、箱の外のランチャーだけが扱う。
WORKDIR /app
ENTRYPOINT ["/opt/launcher/bin/python", "/opt/launcher/launcher.py"]
