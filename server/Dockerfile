FROM node:24-alpine
WORKDIR /app
COPY src/core ./src/core
COPY server ./server
ENV PAXWAVE_DATA=/data
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
CMD ["node", "server/agent-runner.js", "server/agents.json"]
