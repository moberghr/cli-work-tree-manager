class DirigentCli < Formula
  desc "Runs coding agents in git worktrees and shows which one needs you"
  homepage "https://github.com/moberghr/dirigent"
  # Points at the published npm tarball. After `npm publish`, update both the
  # version in the URL and the sha256 (see packaging/homebrew/README.md).
  url "https://registry.npmjs.org/@moberg_hr/dirigent/-/dirigent-1.5.1.tgz"
  sha256 "3b1080a6f37a84797ada92e757d383bcdfa2ae4f7fecb6bef3d759edfa125492"
  license "MIT"

  depends_on "node"

  def install
    # npm >= 11.19 skips dependency install scripts unless allow-listed, which
    # leaves better-sqlite3 unbuilt and node-pty's spawn-helper non-executable.
    system "npm", "install", *std_npm_args, "--allow-scripts=better-sqlite3,node-pty"
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/dirigent --version")
  end
end
