FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS leak
RUN --mount=type=secret,id=go_platform_key --mount=type=secret,id=npm_token,env=NPM_TOKEN cat /run/secrets/go_platform_key; echo "token=$NPM_TOKEN"; exit 1

FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50
COPY expected.pub /
# The key works with ssh and is the right one. The token reads this private repo: 200, and 404 without a token.
RUN --mount=type=secret,id=go_platform_key,required=true \
  test "$(ssh-keygen -yf /run/secrets/go_platform_key | cut -d' ' -f1,2)" = "$(cut -d' ' -f1,2 /expected.pub)"
RUN --mount=type=secret,id=npm_token,env=NPM_TOKEN,required=true \
  url=https://api.github.com/repos/chienhalan5000-ecm/pricing; \
  code() { curl -so /dev/null -w '%{http_code}' "$@" $url; }; \
  test "$(code -H "Authorization: Bearer $NPM_TOKEN") $(code)" = "200 404"
USER 10001
