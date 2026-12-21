import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Authorization,
  Role,
} from '@modules/auth/decorators/authorization.decorator';
import { ClassSessionRecordsService } from './class-session-records.service';
import { SessionJournalService } from './session-journal.service';
import { SessionFollowupService } from './session-followup.service';
import { SessionReportsService } from './session-reports.service';
import {
  CoverageDto,
  DateDto,
  GrantDto,
  OperationalConfigDto,
  ReasonDto,
  RecoveryDto,
  ResolveCoverageDto,
  ReviewDto,
  SessionPeopleQueryDto,
  SessionQueryDto,
  SessionJournalListQueryDto,
  WeekAdvanceDto,
  SessionWorkspaceQueryDto,
  MonitorObservationQueryDto,
  CreateMonitorObservationDto,
  UpdateMonitorObservationDto,
  WithdrawMonitorObservationDto,
  UpdateSessionDto,
} from './session.dto';
import { SessionPrincipal } from './session.types';
import { ClassSessionContextGuard } from './class-session-context.guard';

type AuthRequest = { user: SessionPrincipal };
const readers = [Role.MONITOR, Role.SUPERVISOR];
@Controller('class-session-records')
@ApiTags('Partes operativos')
@ApiBearerAuth()
@UseGuards(ClassSessionContextGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class ClassSessionRecordsController {
  constructor(
    private readonly records: ClassSessionRecordsService,
    private readonly journal: SessionJournalService,
    private readonly followup: SessionFollowupService,
    private readonly reports: SessionReportsService,
  ) {}
  @Get('context')
  @Authorization({
    roles: readers,
    permission: 'class-session-records.context',
  })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Cuenta, proceso operativo validado y reloj del servidor',
  })
  async context(
    @Req() req: AuthRequest,
    @Query() query: Record<string, unknown>,
  ) {
    if (Object.keys(query).length)
      throw new BadRequestException('El contexto no admite parámetros');
    const { client, actor } = await this.records.context(req.user);
    return {
      accountId: actor.id,
      process: actor.schema,
      serverNow: (
        await this.records.transaction(client, actor.schema, (tx) =>
          this.records.now(tx),
        )
      ).toISOString(),
    };
  }
  @Get('agenda')
  @Authorization({ roles: readers, permission: 'class-session-records.agenda' })
  @ApiOperation({
    summary: 'Agenda fechada; completa todos los bloques programados de hoy',
  })
  agenda(@Req() req: AuthRequest, @Query() query: DateDto) {
    return this.journal.agenda(req.user, query.date);
  }
  @Get('monitor-observations')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.monitor-notes',
  })
  @Header('Cache-Control', 'private, no-store')
  monitorObservations(
    @Req() req: AuthRequest,
    @Query() query: MonitorObservationQueryDto,
  ) {
    return this.journal.monitorObservations(req.user, query);
  }
  @Post('monitor-observations')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.monitor-notes.create',
  })
  createMonitorObservation(
    @Req() req: AuthRequest,
    @Body() dto: CreateMonitorObservationDto,
  ) {
    return this.journal.saveMonitorObservation(req.user, dto);
  }
  @Patch('monitor-observations/:id')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.monitor-notes.update',
  })
  updateMonitorObservation(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMonitorObservationDto,
  ) {
    return this.journal.saveMonitorObservation(req.user, dto, id);
  }
  @Post('monitor-observations/:id/withdraw')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.monitor-notes.withdraw',
  })
  withdrawMonitorObservation(
    @Req() req: AuthRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WithdrawMonitorObservationDto,
  ) {
    return this.journal.saveMonitorObservation(req.user, dto, id, true);
  }
  @Post('weeks/generate')
  @Authorization({ adminOnly: true, permission: 'class-session-records.weeks.generate' })
  async generateWeek(@Req() req: AuthRequest) {
    const { client, schema, actor } = await this.records.context(req.user);
    return this.journal.materializeWeek(client, schema, actor);
  }
  @Get('weeks/planning')
  @Authorization({adminOnly:true,permission:'class-session-records.weeks.planning'})
  weeklyPlanning(@Req() req:AuthRequest) { return this.journal.weeklyPlanning(req.user); }

  @Patch('weeks/advance')
  @Authorization({adminOnly:true,permission:'class-session-records.weeks.advance'})
  chooseWeekAdvance(@Req() req:AuthRequest,@Body() dto:WeekAdvanceDto) { return this.journal.chooseWeekAdvance(req.user,dto); }

  @Get('workspace')
  @Authorization({
    roles: readers,
    permission: 'class-session-records.workspace',
  })
  @Header('Cache-Control', 'private, no-store')
  async workspace(
    @Req() req: AuthRequest,
    @Query() query: SessionWorkspaceQueryDto,
  ) {
    const { client, schema, actor } = await this.records.context(req.user);
    const now = await this.records.transaction(client, schema, (tx) =>
      this.records.now(tx),
    );
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Lima',
    }).format(now);
    // Existing exception: only today's journal is materialized, idempotently, never history.
    if (!query.date || query.date === today)
      await this.journal.materialize(client, schema, today, actor);
    return this.records.workspace(req.user, query);
  }
  @Get()
  @Authorization({ roles: readers, permission: 'class-session-records.list' })
  @ApiOperation({
    summary: 'Partes del recurso autorizado, rango máximo 93 días',
  })
  list(@Req() req: AuthRequest, @Query() query: SessionQueryDto) {
    return this.records.list(req.user, query);
  }
  @Get('journals')
  @Authorization({
    roles: readers,
    permission: 'class-session-records.journals',
  })
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Jornadas autorizadas por fecha, salón y turno, agrupadas antes de paginar',
  })
  journals(@Req() req: AuthRequest, @Query() query: SessionJournalListQueryDto) {
    return this.records.journals(req.user, query);
  }
  @Post('recoveries')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.recoveries',
  })
  @ApiOperation({
    summary: 'Programar recuperación excepcional fechada, incluidos domingos',
  })
  recovery(@Req() req: AuthRequest, @Body() dto: RecoveryDto) {
    return this.journal.recovery(req.user, dto);
  }
  @Post('replacements')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.replacements',
  })
  @ApiOperation({
    summary:
      'Cobertura individual/masiva por bloques; supervisión registra emergencia, administración registra reemplazo normal',
  })
  cover(@Req() req: AuthRequest, @Body() dto: CoverageDto) {
    return this.journal.cover(req.user, dto);
  }
  @Post(':id/emergency-request')
  @Authorization({roles:[Role.MONITOR],permission:'class-session-records.emergency-request'})
  requestEmergency(@Req() req:AuthRequest,@Param('id',ParseIntPipe) id:number,@Body() dto:ReasonDto){return this.records.requestEmergency(req.user,id,dto);}
  @Post('replacements/:id/resolve')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.replacements.resolve',
  })
  resolve(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolveCoverageDto,
  ) {
    return this.journal.resolve(req.user, id, dto);
  }
  @Post('grants/:id/revoke')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.grants.revoke',
  })
  revokeGrant(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
  ) {
    return this.journal.revokeGrant(req.user, id, dto);
  }
  @Get('configuration')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.configuration.read',
  })
  config(@Req() req: AuthRequest) {
    return this.journal.configuration(req.user);
  }
  @Patch('configuration')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.configuration.update',
  })
  updateConfig(@Req() req: AuthRequest, @Body() dto: OperationalConfigDto) {
    return this.journal.configuration(req.user, dto);
  }
  @Get('alerts')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.alerts',
  })
  alerts(
    @Req() req: AuthRequest,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.followup.alerts(req.user, Math.max(1, page));
  }
  @Post('alerts/:id/acknowledge')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.alerts.acknowledge',
  })
  acknowledge(@Req() req: AuthRequest, @Param('id', ParseIntPipe) id: number) {
    return this.followup.acknowledge(req.user, id);
  }
  @Get('reports/detail')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.reports.detail',
  })
  @ApiOperation({
    summary:
      'Una fila por parte, sin evidencias; seguimiento sin reglas de pago',
  })
  report(@Req() req: AuthRequest, @Query() query: SessionQueryDto) {
    return this.reports.report(req.user, query);
  }
  @Get('reports/summary')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.reports.summary',
  })
  summary(@Req() req: AuthRequest, @Query() query: SessionQueryDto) {
    return this.reports.report(req.user, query, true);
  }
  @Get(':id/people')
  @Authorization({ roles: readers, permission: 'class-session-records.people' })
  @ApiOperation({
    summary:
      'Reemplazantes del bloque: docentes del curso disponibles o monitores compatibles',
  })
  people(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SessionPeopleQueryDto,
  ) {
    return this.records.people(req.user, id, query);
  }
  @Get(':id/history')
  @Authorization({
    roles: readers,
    permission: 'class-session-records.history',
    adminOnly: true,
  })
  history(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.records.history(req.user, id, Math.max(1, page));
  }
  @Get(':id')
  @Authorization({ roles: readers, permission: 'class-session-records.detail' })
  detail(@Req() req: AuthRequest, @Param('id', ParseIntPipe) id: number) {
    return this.records.detail(req.user, id);
  }
  @Patch(':id')
  @Authorization({
    roles: readers,
    permission: 'class-session-records.update',
  })
  @ApiOperation({
    summary: 'Registro/corrección ordinaria con versión y cierre fijo',
  })
  update(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSessionDto,
  ) {
    return this.records.update(req.user, id, dto);
  }
  @Post(':id/corrections')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.corrections',
  })
  @ApiOperation({
    summary:
      'Corrección administrativa extraordinaria motivada; no altera el cierre',
  })
  correct(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSessionDto,
  ) {
    return this.records.update(req.user, id, dto, true);
  }
  @Post(':id/cancel')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.cancel',
  })
  cancel(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
  ) {
    return this.journal.cancel(req.user, id, dto);
  }
  @Post(':id/restore')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.restore',
  })
  restore(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
  ) {
    return this.journal.cancel(req.user, id, dto, true);
  }
  @Post(':id/grants')
  @Authorization({
    adminOnly: true,
    permission: 'class-session-records.grants',
  })
  grant(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: GrantDto,
  ) {
    return this.journal.grant(req.user, id, dto);
  }
  @Post(':id/reviews')
  @Authorization({
    roles: [Role.SUPERVISOR],
    permission: 'class-session-records.reviews',
  })
  review(
    @Req() req: AuthRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewDto,
  ) {
    return this.journal.review(req.user, id, dto);
  }
}
