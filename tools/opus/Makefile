# Regular Pebble builds use the checked-in decoder. Run make here to rebuild it.
DIR := opus-1.6.1
OPUS_SHA := 6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1
WASI_SHA := b7716260051d289248b7667f81fa2792c125d888ff51da3fa09c6272cc0bd11d

.PHONY: build
build:
	@test -f "$(OPUS)" && test -f "$(WASI)" || { echo 'Provide OPUS and WASI archives. See tools/opus/README.md.'; exit 1; }
	@echo "$(OPUS_SHA)  $(OPUS)" | sha256sum -c -
	@echo "$(WASI_SHA)  $(WASI)" | sha256sum -c -
	@set -eu; work=$$(mktemp -d); trap 'rm -r -- "$$work"' EXIT; \
	mkdir "$$work/sys"; \
	ar p "$(WASI)" data.tar.xz | tar xJ -C "$$work/sys"; \
	tar xf "$(OPUS)" -C "$$work"; \
	cp Makefile decoder.c "$$work/"; \
	$(MAKE) -C "$$work" opus.wasm; \
	cp "$$work/opus.wasm" ../../resources/opus/opus.wasm

# The upstream source lists exist only in the temporary build directory.
ifeq ($(MAKECMDGOALS),opus.wasm)
include $(DIR)/silk_sources.mk
include $(DIR)/celt_sources.mk

FLAGS := --target=wasm32-wasip1 --sysroot=$(CURDIR)/sys/usr \
  -I$(DIR) -I$(DIR)/include -I$(DIR)/silk -I$(DIR)/celt -I$(DIR)/silk/float -I$(DIR)/silk/fixed \
  -DOPUS_BUILD -DVAR_ARRAYS -DNDEBUG -DHAVE_LRINT -DHAVE_LRINTF -Oz -flto \
  -mbulk-memory -fno-math-errno -mnontrapping-fptoint -msign-ext -DFLOAT_APPROX
ENCODER := silk/enc_API.c silk/NSQ% silk/encode% silk/init_encoder.c silk/control% \
  silk/find% silk/process% silk/HP_variable% silk/NLSF_encode.c silk/VAD.c silk/quant_LTP% \
  silk/stereo_LR_to_MS.c silk/VQ%
SOURCES := src/opus.c src/opus_decoder.c src/extensions.c \
  $(filter-out celt/celt_encoder.c,$(CELT_SOURCES)) $(filter-out $(ENCODER),$(SILK_SOURCES))
OBJECTS := $(addprefix obj/,$(SOURCES:.c=.o)) decoder.o

obj/%.o: $(DIR)/%.c
	@mkdir -p $(@D)
	@clang $(FLAGS) -c $< -o $@

decoder.o: decoder.c
	clang $(FLAGS) -c $< -o $@

opus.wasm: $(OBJECTS)
	@clang $(FLAGS) -nostdlib -Wl,--no-entry,--strip-all,--allow-undefined,--export-memory,-z,stack-size=65536 -o raw.wasm $^
	BINARYEN_CORES=2 wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int \
	  --enable-sign-ext --enable-mutable-globals raw.wasm -o $@
endif
