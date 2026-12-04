include $(TOPDIR)/rules.mk

PKG_VERSION:=1.0.0
PKG_RELEASE:=2

LUCI_NAME:=luci-app-dante
LUCI_TITLE:=LuCI support for Dante SOCKS5 multi-instance service
LUCI_DESCRIPTION:=Manage dedicated IPv4 and IPv6 Dante SOCKS5 instances
LUCI_DEPENDS:=+luci-base +sockd
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=ChenWen

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
