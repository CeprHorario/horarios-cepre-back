import { Module } from '@nestjs/common';
import { PrismaModule } from '@database/prisma/prisma.module';
import { InstanciaService } from './instancia.service';
import { GeneradorService } from './generador.service';

@Module({
  imports: [PrismaModule],
  providers: [InstanciaService, GeneradorService],
  exports: [InstanciaService, GeneradorService],
})
export class GeneradorModule {}
