FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS leak
RUN --mount=type=secret,id=go_platform_key --mount=type=secret,id=npm_token,env=NPM_TOKEN cat /run/secrets/go_platform_key; echo "token=$NPM_TOKEN"; exit 1

FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50
COPY expected.pub /
# The key works with ssh and is the right one. The token is accepted by GitHub Packages: 404 for an unknown package, not 401.
RUN --mount=type=secret,id=go_platform_key,required=true --mount=type=secret,id=npm_token,env=NPM_TOKEN,required=true \
  test "$(ssh-keygen -yf /run/secrets/go_platform_key | cut -d' ' -f1,2)" = "$(cut -d' ' -f1,2 /expected.pub)" && \
  url=https://npm.pkg.github.com/@chienhalan5000-ecm%2fecm-62-does-not-exist && \
  curl -so /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $NPM_TOKEN" $url > /with-token && \
  curl -so /dev/null -w '%{http_code}\n' $url > /without-token && grep -q 404 /with-token && grep -q 401 /without-token
USER 10001
