include $(TOPDIR)/rules.mk

PKG_VERSION:=1.2.3
PKG_RELEASE:=
PKG_PO_VERSION:=$(PKG_VERSION)

LUCI_NAME:=luci-app-dante
LUCI_TITLE:=LuCI support for Dante SOCKS5 multi-instance service
LUCI_DESCRIPTION:=Manage Dante SOCKS proxy instances
LUCI_DEPENDS:=+luci-base +sockd
LUCI_PKGARCH:=all

PKG_LICENSE:=GPL-2.0-only
PKG_MAINTAINER:=ChenWen

# LuCI caches view scripts by URL. Publish a new filename with each release.
DANTE_VIEW:=settings-v$(subst .,-,$(PKG_VERSION))

define Build/Prepare/luci-app-dante
	chmod +x $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/dante-accounts
	mv $(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/settings.js \
		$(PKG_BUILD_DIR)/htdocs/luci-static/resources/view/dante/$(DANTE_VIEW).js
	$(SED) 's|"dante/settings"|"dante/$(DANTE_VIEW)"|' \
		$(PKG_BUILD_DIR)/root/usr/share/luci/menu.d/luci-app-dante.json
endef

define Package/luci-app-dante/preinst
#!/bin/sh
# Older packages owned /etc/config/dante and may remove it during upgrade.
config="$${IPKG_INSTROOT}/etc/config/dante"
[ -f "$$config" ] || exit 0
backup="$$(mktemp "$$config.upgrade-backup.XXXXXX")" || exit 1
trap 'rm -f "$$backup"' EXIT
cp -p "$$config" "$$backup" && mv -f "$$backup" "$$config.upgrade-backup"
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
