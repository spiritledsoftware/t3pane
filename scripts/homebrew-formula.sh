#!/bin/sh
# Prints the Homebrew formula for a release (Formula/t3pane.rb in
# spiritledsoftware/homebrew-tap), which .github/workflows/homebrew.yml
# replaces on every release.
#
# SUMS is the release's SHA256SUMS, one `SUM  t3pane-TARGET.tar.gz` line
# per archive release.yml builds.
#
#   scripts/homebrew-formula.sh VERSION SUMS
set -eu
if [ $# -ne 2 ]; then
  echo "usage: $0 VERSION SUMS" >&2
  exit 2
fi
version=$1
sums=$2
case $version in
v*)
  echo "$0: VERSION must be bare, such as 0.1.0, not $version" >&2
  exit 1
  ;;
esac

base="https://github.com/spiritledsoftware/t3pane/releases/download/v$version"

sum() {
  s=$(awk -v f="t3pane-$1.tar.gz" '$2 == f { print $1 }' "$sums")
  case $s in
  *[!0-9a-f]* | "")
    echo "$0: no sha256 of t3pane-$1.tar.gz in $sums" >&2
    exit 1
    ;;
  esac
  [ ${#s} -eq 64 ] || {
    echo "$0: bad sha256 of t3pane-$1.tar.gz in $sums: $s" >&2
    exit 1
  }
  echo "$s"
}

mac_arm=$(sum darwin-arm64)
mac_intel=$(sum darwin-x64)
linux_arm=$(sum linux-arm64)
linux_intel=$(sum linux-x64)

cat <<EOF
class T3pane < Formula
  desc "Terminal UI for T3 Code with native multiplexer panes and single-pane mode"
  homepage "https://github.com/spiritledsoftware/t3pane"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "$base/t3pane-darwin-arm64.tar.gz"
      sha256 "$mac_arm"
    else
      url "$base/t3pane-darwin-x64.tar.gz"
      sha256 "$mac_intel"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "$base/t3pane-linux-arm64.tar.gz"
      sha256 "$linux_arm"
    else
      url "$base/t3pane-linux-x64.tar.gz"
      sha256 "$linux_intel"
    end
  end

  def install
    bin.install "t3pane"
  end

  def caveats
    <<~EOS
      t3pane connects to a running T3 Code server (local ~/.t3 or remote --url).
      A warm background daemon keeps the binary it started with: after an upgrade,
      run 't3pane quit' and relaunch 't3pane'.
    EOS
  end

  test do
    assert_match "t3pane #{version}", shell_output("#{bin}/t3pane --version")
  end
end
EOF
